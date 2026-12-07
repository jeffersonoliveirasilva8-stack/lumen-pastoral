// @vitest-environment node
// Critério das Missas Solenes (07/12/2026): só entra quem teve presença confirmada
// na última formação; todas as funções da solene por mérito.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import { escolherUltimaFormacao, type EventoFormacao } from "./formacao-solene";
import { avaliarElegibilidade } from "./elegibilidade-escala";
import {
  computarPlano,
  type CelebracaoPreview,
  type MembroPlano,
} from "./plano-geracao";
import {
  avaliarAtribuicoesManuais,
  type DadosValidacaoManual,
} from "./validacao-atribuicao";

const AGORA = new Date("2026-12-07T15:00:00Z");
const ev = (
  id: string,
  data: string,
  extra: Partial<EventoFormacao> = {},
): EventoFormacao => ({
  id,
  titulo: id,
  tipo: "formacao",
  data_inicio: data,
  ativo: true,
  escala_id: null,
  ...extra,
});

describe("escolherUltimaFormacao", () => {
  it("usa a formação mais recente com presença registrada", () => {
    const r = escolherUltimaFormacao(
      [ev("nov", "2026-11-20T22:00:00Z"), ev("dez", "2026-12-04T22:00:00Z")],
      [
        { evento_id: "nov", membro_id: "a", presente: true },
        { evento_id: "dez", membro_id: "b", presente: true },
        { evento_id: "dez", membro_id: "c", presente: false },
        { evento_id: "dez", membro_id: "d", presente: null },
      ],
      AGORA,
    );
    expect(r?.id).toBe("dez");
    expect(r?.presentes).toEqual(["b"]);
  });

  it("formação sem chamada feita não zera a lista: vale a anterior", () => {
    const r = escolherUltimaFormacao(
      [ev("nov", "2026-11-20T22:00:00Z"), ev("dez", "2026-12-04T22:00:00Z")],
      [
        { evento_id: "nov", membro_id: "a", presente: true },
        { evento_id: "dez", membro_id: "b", presente: null },
      ],
      AGORA,
    );
    expect(r?.id).toBe("nov");
  });

  it("ignora eventos de escala, outros tipos, inativos e futuros", () => {
    const r = escolherUltimaFormacao(
      [
        ev("ok", "2026-11-01T22:00:00Z"),
        ev("escala", "2026-12-05T22:00:00Z", { escala_id: "e1" }),
        ev("reuniao", "2026-12-05T22:00:00Z", { tipo: "reuniao" }),
        ev("inativo", "2026-12-05T22:00:00Z", { ativo: false }),
        ev("futuro", "2026-12-20T22:00:00Z"),
      ],
      ["ok", "escala", "reuniao", "inativo", "futuro"].map((id) => ({
        evento_id: id,
        membro_id: id,
        presente: true,
      })),
      AGORA,
    );
    expect(r?.id).toBe("ok");
  });

  it("sem nenhuma presença registrada → null (critério desligado)", () => {
    expect(
      escolherUltimaFormacao([ev("x", "2026-12-01T22:00:00Z")], [], AGORA),
    ).toBeNull();
  });
});

describe("regra central: sem_formacao", () => {
  const m = { id: "a", ministerio_ids: ["f"] };
  it("bloqueia quem não está na lista quando a regra está ligada", () => {
    expect(
      avaliarElegibilidade(
        m,
        { ministerio_id: "f" },
        {
          data: "2026-12-08",
          indisponibilidades: [],
          aptosSolene: new Set(["b"]),
        },
      ),
    ).toBe("sem_formacao");
    expect(
      avaliarElegibilidade(
        m,
        { ministerio_id: "f" },
        {
          data: "2026-12-08",
          indisponibilidades: [],
          aptosSolene: new Set(["a"]),
        },
      ),
    ).toBeNull();
    expect(
      avaliarElegibilidade(
        m,
        { ministerio_id: "f" },
        { data: "2026-12-08", indisponibilidades: [] },
      ),
    ).toBeNull();
  });
});

describe("plano do assistente com Missa Solene", () => {
  const membro = (id: string): MembroPlano => ({
    id,
    nome: id,
    score: 50,
    forcar_escalacao_solene: false,
    restricoes_dia_semana: [],
    sexo: "M",
    prioridade_escala: "nenhuma",
  });
  const cel = (
    id: string,
    data: string,
    solene: boolean,
  ): CelebracaoPreview => ({
    _id: id,
    titulo: id,
    data,
    hora_inicio: "19:00",
    local: null,
    tipo: "tipo_missa",
    tipo_missa_id: null,
    solene,
    tem_adoracao: false,
    tem_bispo: false,
    missaPadraoId: `mp-${id}`,
    funcoes: [
      {
        ministerio_id: "f",
        ministerio_nome: "Acólito",
        ministerio_cor: "#000",
        quantidade: 2,
      },
    ],
  });
  const base = {
    membros: ["a", "b", "c", "d"].map(membro),
    membroMinisterios: { f: ["a", "b", "c", "d"] },
    membroAtuacoes: {},
    assignmentHistory: [],
    indisponibilidades: [],
    funcaoRestricoes: [],
    membroMissaRestricoes: {},
    incompatibilidades: [],
    preferenciaisSolene: [],
    missasPadrao: [],
    regrasEscala: {},
    usaTochas: false,
  };

  it("na solene só escala quem estava na formação; nas comuns, todos", () => {
    const r = computarPlano({ ...base, aptosFormacaoSolene: ["c"] }, [
      cel("solene", "2026-12-08", true),
      cel("comum", "2026-12-10", false),
    ]);
    const solene = r.plano.find((p) => p.cel._id === "solene")!;
    expect(solene.alocacoes.map((a) => a.membro_id)).toEqual(["c"]);
    expect(solene.funcoesVagas[0]?.motivo ?? "").toContain("última formação");
    const comum = r.plano.find((p) => p.cel._id === "comum")!;
    expect(comum.alocacoes).toHaveLength(2);
    expect(r.sumario.violacoesRemovidas).toBe(0);
  });

  it("sem formação registrada, a regra não se aplica", () => {
    const r = computarPlano(base, [cel("solene", "2026-12-08", true)]);
    expect(r.plano[0].alocacoes).toHaveLength(2);
  });
});

describe("inclusão manual em Missa Solene", () => {
  const dados = (aptos?: string[]): DadosValidacaoManual => ({
    escala: { id: "e1", data: "2026-12-08", ignorarIndisponibilidades: false },
    membros: [{ id: "a", ministerio_ids: ["f"] }],
    nomes: { a: "Ana" },
    nomesFuncoes: { f: "Acólito" },
    funcoes: [{ ministerio_id: "f" }],
    indisponibilidades: [],
    naoPodeMissa: new Set(),
    outrasEscalas: [],
    impedirRepeticaoConsecutiva: false,
    permitirDuplicidade: false,
    incompatibilidades: [],
    aptosSolene: aptos ? new Set(aptos) : undefined,
  });
  it("bloqueia quem não teve presença confirmada na última formação", () => {
    const p = avaliarAtribuicoesManuais(
      dados(["b"]),
      [{ membro_id: "a", ministerio_id: "f" }],
      [{ membro_id: "a", ministerio_id: "f" }],
    );
    expect(p[0]?.motivo).toBe("sem_formacao");
    expect(p[0]?.texto).toContain("última formação");
    expect(
      avaliarAtribuicoesManuais(
        dados(["a"]),
        [{ membro_id: "a", ministerio_id: "f" }],
        [{ membro_id: "a", ministerio_id: "f" }],
      ),
    ).toEqual([]);
  });
});
