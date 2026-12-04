import { describe, it, expect } from "vitest";
import {
  agrupar,
  precisaReavaliacao,
  justificativaValida,
  mensagemErroSuspensao,
  resumoCriterio,
  rotuloEvento,
  type SuspensaoLinha,
} from "./suspensoes";

const base: SuspensaoLinha = {
  id: "1",
  membro_id: "m",
  membro_nome: "Fulano",
  funcoes: ["Missal"],
  status: "aprovada",
  ativa: true,
  origem: "automatica",
  motivo: null,
  criterio: null,
  criterio_atual: null,
  criterio_atendido: true,
  identificada_em: "2026-12-01T00:00:00Z",
  reavaliado_em: null,
  decidido_por_nome: "X",
  decidido_em: "2026-12-02T00:00:00Z",
  decisao_justificativa: null,
  encerrada_em: null,
  encerrada_por_nome: null,
  encerrada_motivo: null,
  imune_ate: null,
  revisada_em: null,
  revisada_por_nome: null,
  revisao_justificativa: null,
};
const L = (o: Partial<SuspensaoLinha>): SuspensaoLinha => ({ ...base, ...o });

describe("suspensoes", () => {
  it("separa pendentes, aprovadas, rejeitadas e reavaliação", () => {
    const g = agrupar([
      L({ id: "p", status: "pendente", ativa: false }),
      L({ id: "r", status: "rejeitada", ativa: false }),
      L({ id: "a" }),
      L({ id: "n", criterio_atendido: false }),
      L({
        id: "l",
        origem: "legado_automatica",
        decidido_em: null,
        decidido_por_nome: null,
        criterio_atendido: null,
      }),
    ]);
    expect(g.pendentes.map((x) => x.id)).toEqual(["p"]);
    expect(g.rejeitadas.map((x) => x.id)).toEqual(["r"]);
    expect(g.aprovadas.map((x) => x.id)).toEqual(["a"]);
    expect(g.reavaliacao.map((x) => x.id).sort()).toEqual(["l", "n"]);
  });
  it("suspensão manual nunca vai para reavaliação por critério", () => {
    expect(
      precisaReavaliacao(L({ origem: "manual", criterio_atendido: false })),
    ).toBe(false);
  });
  it("revisada sai da lista, mas volta se for sinalizada de novo depois", () => {
    const rev = {
      origem: "legado_automatica" as const,
      decidido_em: null,
      revisada_em: "2026-12-05T00:00:00Z",
    };
    expect(precisaReavaliacao(L({ ...rev, criterio_atendido: null }))).toBe(
      false,
    );
    expect(
      precisaReavaliacao(
        L({
          ...rev,
          criterio_atendido: false,
          reavaliado_em: "2026-12-06T00:00:00Z",
        }),
      ),
    ).toBe(true);
  });
  it("suspensão encerrada fica em aprovadas (histórico), não em reavaliação", () => {
    const g = agrupar([L({ ativa: false, criterio_atendido: false })]);
    expect(g.aprovadas).toHaveLength(1);
    expect(g.reavaliacao).toHaveLength(0);
  });
  it("justificativa exige 5 caracteres úteis", () => {
    expect(justificativaValida("  abc ")).toBe(false);
    expect(justificativaValida("motivo")).toBe(true);
  });
  it("traduz erros e resume critério", () => {
    expect(mensagemErroSuspensao("pedido_ja_decidido")).toMatch(
      /já foi decidido/,
    );
    expect(mensagemErroSuspensao("xyz")).toBe("Erro: xyz");
    expect(
      resumoCriterio({
        convocacoes: 3,
        ausencias: 2,
        taxa_ausencia: 0.67,
        janela_dias: 45,
      }),
    ).toBe("2 ausências em 3 convocações (67%) — janela de 45 dias");
    expect(resumoCriterio(null)).toBeNull();
  });
  it("rotula eventos do histórico", () => {
    const e = {
      id: "1",
      decisao_id: "d",
      evento: "reavaliada" as const,
      ator_nome: null,
      ator_papel: "sistema",
      justificativa: null,
      detalhes: { criterio_atendido: false },
      criado_em: "2026-12-01T00:00:00Z",
    };
    expect(rotuloEvento(e)).toBe("Reavaliação: não atende mais o critério");
    expect(rotuloEvento({ ...e, evento: "retirada", detalhes: {} })).toBe(
      "Suspensão retirada",
    );
  });
});
