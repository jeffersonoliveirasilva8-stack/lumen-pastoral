// @vitest-environment node
// Regra central de elegibilidade: mesma resposta para motor, cobertura mínima e validação final.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import { avaliarElegibilidade, estaIndisponivelNaData, montarMapaIncompat, type ContextoElegibilidade } from "./elegibilidade-escala";

const F = { ministerio_id: "leit", atuacoes_exigidas: ["cer"] };
const M = { id: "m", ministerio_ids: ["leit"], atuacao_ids: ["cer"] };
const ctx = (extra: Partial<ContextoElegibilidade> = {}): ContextoElegibilidade => ({ data: "2026-12-10", indisponibilidades: [], ...extra });

describe("avaliarElegibilidade", () => {
  it("elegível quando nada bloqueia", () => expect(avaliarElegibilidade(M, F, ctx())).toBeNull());
  it("sem vínculo", () => expect(avaliarElegibilidade({ ...M, ministerio_ids: [] }, F, ctx())).toBe("sem_vinculo"));
  it("função proibida", () => expect(avaliarElegibilidade({ ...M, funcoes_nao_pode_ids: ["leit"] }, F, ctx())).toBe("funcao_nao_pode"));
  it("atuação exigida", () => expect(avaliarElegibilidade({ ...M, atuacao_ids: ["aco"] }, F, ctx())).toBe("atuacao"));
  it("suspenso", () => expect(avaliarElegibilidade({ ...M, suspenso: true }, F, ctx())).toBe("suspenso"));
  it("suspenso continua bloqueado mesmo ignorando indisponibilidades", () =>
    expect(avaliarElegibilidade({ ...M, suspenso: true }, F, ctx({ ignorarIndisponibilidades: true }))).toBe("suspenso"));
  it("indisponível", () => expect(avaliarElegibilidade(M, F, ctx({ indisponibilidades: [{ membro_id: "m", data: "2026-12-10" }] }))).toBe("indisponivel"));
  it("não posso nesta missa", () => expect(avaliarElegibilidade(M, F, ctx({ naoPodeMissa: new Set(["m"]) }))).toBe("nao_pode_missa"));
  it("mesmo dia vale mesmo ignorando indisponibilidades", () =>
    expect(avaliarElegibilidade(M, F, ctx({ ocupadosNoDia: new Set(["m"]), ignorarIndisponibilidades: true }))).toBe("mesmo_dia"));
  it("dia anterior/seguinte", () => expect(avaliarElegibilidade(M, F, ctx({ diasAdjacentes: new Set(["m"]) }))).toBe("dia_adjacente"));
  it("já na celebração (sem duplicidade)", () => {
    expect(avaliarElegibilidade(M, F, ctx({ jaNaCelebracao: new Set(["m"]) }))).toBe("ja_na_celebracao");
    expect(avaliarElegibilidade(M, F, ctx({ jaNaCelebracao: new Set(["m"]), duplicidadePermitida: true }))).toBeNull();
  });
  it("incompatível com alguém já escalado", () =>
    expect(avaliarElegibilidade(M, F, ctx({ jaNaCelebracao: new Set(["x"]), incompat: montarMapaIncompat([{ membro_a_id: "x", membro_b_id: "m" }]) }))).toBe("incompativel"));
});

describe("estaIndisponivelNaData", () => {
  it("intervalo cobre do início ao fim; cancelada não conta", () => {
    const i = [{ membro_id: "m", data: "2026-12-08", data_fim: "2026-12-12", tipo: "intervalo" }];
    expect(estaIndisponivelNaData("m", "2026-12-12", i)).toBe(true);
    expect(estaIndisponivelNaData("m", "2026-12-13", i)).toBe(false);
    expect(estaIndisponivelNaData("m", "2026-12-10", [{ ...i[0], cancelada: true }])).toBe(false);
  });
});
