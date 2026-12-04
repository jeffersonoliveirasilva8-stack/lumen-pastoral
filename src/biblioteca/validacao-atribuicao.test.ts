// @vitest-environment node
// Operações manuais de escala passam pela mesma regra central do motor, com dados frescos.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import {
  avaliarAtribuicoesManuais,
  garantirAtribuicoesValidas,
  type DadosValidacaoManual,
} from "./validacao-atribuicao";

const LEIT = "min-leit", MISSAL = "min-missal", CER = "atu-cer", ACO = "atu-aco";
const DATA = "2026-12-10";

function dados(extra: Partial<DadosValidacaoManual> = {}): DadosValidacaoManual {
  return {
    escala: { id: "esc", data: DATA, ignorarIndisponibilidades: false },
    membros: [
      { id: "cer", ministerio_ids: [LEIT, MISSAL], atuacao_ids: [CER] },
      { id: "aco", ministerio_ids: [LEIT, MISSAL], atuacao_ids: [ACO] },
    ],
    nomes: { cer: "Cerimoniário", aco: "Acólito" },
    nomesFuncoes: { [LEIT]: "Ce. Leitores", [MISSAL]: "Missal" },
    funcoes: [{ ministerio_id: LEIT, atuacoes_exigidas: [CER] }, { ministerio_id: MISSAL }],
    indisponibilidades: [],
    naoPodeMissa: new Set(),
    outrasEscalas: [],
    impedirRepeticaoConsecutiva: true,
    permitirDuplicidade: false,
    incompatibilidades: [],
    ...extra,
  };
}
const motivos = (d: DadosValidacaoManual, novas: { membro_id: string; ministerio_id: string }[], finais = novas) =>
  avaliarAtribuicoesManuais(d, finais, novas).map((p) => p.motivo);

describe("atribuição manual — regra central", () => {
  it("válida quando nada bloqueia", () => expect(motivos(dados(), [{ membro_id: "cer", ministerio_id: LEIT }])).toEqual([]));
  it("acólito em função que exige cerimoniário", () =>
    expect(motivos(dados(), [{ membro_id: "aco", ministerio_id: LEIT }])).toEqual(["atuacao"]));
  it("suspenso", () => {
    const d = dados(); d.membros[0].suspenso = true;
    expect(motivos(d, [{ membro_id: "cer", ministerio_id: MISSAL }])).toEqual(["suspenso"]);
  });
  it("indisponível e \"não posso\"; a escala com 'ignorar indisponibilidades' libera os dois", () => {
    const d = dados({ indisponibilidades: [{ membro_id: "cer", data: DATA }], naoPodeMissa: new Set(["aco"]) });
    const novas = [{ membro_id: "cer", ministerio_id: MISSAL }, { membro_id: "aco", ministerio_id: MISSAL }];
    expect(motivos(d, novas)).toEqual(["indisponivel", "nao_pode_missa"]);
    expect(motivos({ ...d, escala: { ...d.escala, ignorarIndisponibilidades: true } }, novas)).toEqual([]);
  });
  it("outra celebração no mesmo dia; permitir_duplicidade da paróquia libera", () => {
    const d = dados({ outrasEscalas: [{ membro_id: "cer", data: DATA, escala_id: "outra" }] });
    expect(motivos(d, [{ membro_id: "cer", ministerio_id: MISSAL }])).toEqual(["mesmo_dia"]);
    expect(motivos({ ...d, permitirDuplicidade: true }, [{ membro_id: "cer", ministerio_id: MISSAL }])).toEqual([]);
  });
  it("a própria escala não conta como 'outra celebração'", () =>
    expect(motivos(dados({ outrasEscalas: [{ membro_id: "cer", data: DATA, escala_id: "esc" }] }), [{ membro_id: "cer", ministerio_id: MISSAL }])).toEqual([]));
  it("dia anterior e seguinte", () => {
    for (const data of ["2026-12-09", "2026-12-11"]) {
      expect(motivos(dados({ outrasEscalas: [{ membro_id: "cer", data, escala_id: "x" }] }), [{ membro_id: "cer", ministerio_id: MISSAL }])).toEqual(["dia_adjacente"]);
    }
  });
  it("duas funções na mesma missa só se a função permitir duplicidade", () => {
    const finais = [{ membro_id: "cer", ministerio_id: LEIT }, { membro_id: "cer", ministerio_id: MISSAL }];
    const nova = [{ membro_id: "cer", ministerio_id: MISSAL }];
    expect(motivos(dados(), nova, finais)).toEqual(["ja_na_celebracao"]);
    const d = dados(); d.funcoes[1].duplicidade_permitida = true;
    expect(motivos(d, nova, finais)).toEqual([]);
  });
  it("incompatíveis na mesma missa", () => {
    const finais = [{ membro_id: "aco", ministerio_id: MISSAL }, { membro_id: "cer", ministerio_id: LEIT }];
    expect(motivos(dados({ incompatibilidades: [{ membro_a_id: "aco", membro_b_id: "cer" }] }), [finais[1]], finais)).toEqual(["incompativel"]);
  });
  it("função inexistente na escala e membro inativo", () => {
    expect(motivos(dados(), [{ membro_id: "cer", ministerio_id: "outra" }])).toEqual(["funcao_ausente"]);
    expect(motivos(dados(), [{ membro_id: "sumiu", ministerio_id: MISSAL }])).toEqual(["membro_inativo"]);
  });
});

// ── Cliente Supabase falso: aplica eq/in/gte/lte simples, ignora o resto ─────
type Linhas = Record<string, Record<string, unknown>[]>;
function clienteFalso(tabelas: Linhas, decisoes: Record<string, unknown>[], registro: string[] = []) {
  const builder = (linhas: Record<string, unknown>[]) => {
    let rows = linhas;
    const valor = (r: Record<string, unknown>, col: string) =>
      col.includes(".") ? (r[col.split(".")[0]] as Record<string, unknown> | undefined)?.[col.split(".")[1]] : r[col];
    const b: any = {
      select: () => b, or: () => b, order: (c: string) => { registro.push(`order:${c}`); return b; }, limit: () => b,
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => valor(r, c) === undefined || valor(r, c) === v); return b; },
      in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => valor(r, c) === undefined || vs.includes(valor(r, c))); return b; },
      gte: (c: string, v: string) => { rows = rows.filter((r) => valor(r, c) === undefined || String(valor(r, c)) >= v); return b; },
      lte: (c: string, v: string) => { rows = rows.filter((r) => valor(r, c) === undefined || String(valor(r, c)) <= v); return b; },
      range: (a: number, z: number) => Promise.resolve({ data: rows.slice(a, z + 1), error: null }),
      single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok, ko),
    };
    return b;
  };
  return {
    from: (t: string) => builder(tabelas[t] ?? []),
    rpc: (fn: string) => { registro.push(`rpc:${fn}`); return builder(decisoes); },
  };
}

const base = (): Linhas => ({
  membros: [{ id: "matheus", nome: "Matheus", ativo: true }],
  membro_ministerios: [{ membro_id: "matheus", ministerio_id: MISSAL }],
  membro_funcao_restricoes: [], membro_atuacoes: [],
  escala_funcoes: [{ escala_id: "esc", ministerio_id: MISSAL, atuacoes_exigidas: null }],
  ministerios: [{ id: MISSAL, nome: "Missal", paroquia_id: "par" }],
  indisponibilidades: [], escala_membros: [], paroquias: [{ id: "par", regras_escala: { impedir_repeticao_consecutiva: true } }],
  missas_padrao: [], membro_incompatibilidades: [], membro_missa_restricoes: [],
});
const ESCALA = { id: "esc", data: DATA, hora_inicio: "20:00", ignorar_indisponibilidades: false };

describe("garantirAtribuicoesValidas — dados frescos do banco", () => {
  it("suspensão criada agora no banco bloqueia, mesmo que a tela ainda mostre o membro elegível", async () => {
    const registro: string[] = [];
    const c = clienteFalso(base(), [{ membro_id: "matheus", tipo: "suspensao", imune_ate: null, motivo: "x", criado_em: "2026-12-04T17:06:41Z" }], registro);
    await expect(garantirAtribuicoesValidas(c, "par", ESCALA, [{ membro_id: "matheus", ministerio_id: MISSAL }]))
      .rejects.toThrow(/Matheus em Missal: está suspenso/);
    expect(registro).toContain("rpc:coord_get_elegibilidade_presenca");
  });

  it("restabelecido (decisão mais recente) pode ser incluído", async () => {
    const c = clienteFalso(base(), [
      { membro_id: "matheus", tipo: "suspensao", imune_ate: null, motivo: "a", criado_em: "2026-11-10T00:00:00Z" },
      { membro_id: "matheus", tipo: "restabelecimento", imune_ate: "2027-01-18", motivo: "b", criado_em: "2026-12-04T16:04:32Z" },
    ]);
    await expect(garantirAtribuicoesValidas(c, "par", ESCALA, [{ membro_id: "matheus", ministerio_id: MISSAL }])).resolves.toBeUndefined();
  });

  it("escala gravada no dia seguinte (fora da tela) bloqueia a inclusão", async () => {
    const t = base();
    t.escala_membros = [{ id: "em1", escala_id: "amanha", membro_id: "matheus", ativo: true, status: "pendente", escalas: { data: "2026-12-11", paroquia_id: "par" } }];
    await expect(garantirAtribuicoesValidas(clienteFalso(t, []), "par", ESCALA, [{ membro_id: "matheus", ministerio_id: MISSAL }]))
      .rejects.toThrow(/dia anterior ou no seguinte/);
  });

  it("mudança de data revalida quem já está escalado", async () => {
    const t = base();
    t.escala_membros = [{ id: "em1", escala_id: "esc", membro_id: "matheus", ministerio_id: MISSAL, ativo: true, status: "pendente", escalas: { data: DATA, paroquia_id: "par" } }];
    t.indisponibilidades = [{ membro_id: "matheus", data: "2026-12-12", tipo: "dia", cancelada: false }];
    await expect(garantirAtribuicoesValidas(clienteFalso(t, []), "par", { ...ESCALA, data: "2026-12-12" }, [], { revalidarExistentes: true }))
      .rejects.toThrow(/indisponível/);
  });

  it("decisões de suspensão são paginadas com ordenação por todas as colunas", async () => {
    const registro: string[] = [];
    await garantirAtribuicoesValidas(clienteFalso(base(), [], registro), "par", ESCALA, [{ membro_id: "matheus", ministerio_id: MISSAL }]);
    expect(registro.filter((r) => r.startsWith("order:"))).toEqual(["order:membro_id", "order:criado_em", "order:tipo", "order:imune_ate", "order:motivo"]);
  });
});
