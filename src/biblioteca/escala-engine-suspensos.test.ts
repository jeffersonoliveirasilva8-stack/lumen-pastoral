// @vitest-environment node
// Suspensos pela regra de presença (FASE 6C): NUNCA são escalados pelo motor, nem como último recurso
// (decisão de 04/12/2026; antes entravam em último recurso — PR #34).
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import { alocarMembros } from "./escala-engine";
import type { FuncaoNecessaria, MembroEngine, ContextoEscala } from "./escala-engine";

const MIN = "min-a";
const contexto: ContextoEscala = { data: "2026-12-01", tipo: "missa", solene: false, tem_bispo: false, tem_adoracao: false };
const funcao = (q: number): FuncaoNecessaria => ({
  ministerio_id: MIN, ministerio_nome: "Ce. Padre", quantidade: q, relevancia: "normal", ordem_prioridade: 0,
} as FuncaoNecessaria);
const membro = (id: string, extra: Partial<MembroEngine> = {}): MembroEngine => ({
  id, nome: id, ativo: true, ministerio_ids: [MIN], sexo: "M", score: 50, prioridade_escala: "nenhuma",
  forcar_escalacao_solene: false, restricoes_dia_semana: [], funcoes_nao_pode_ids: [], atuacao_ids: [], ...extra,
});

describe("suspensos nunca escalados", () => {
  it("único candidato suspenso: a vaga fica vazia, com motivo explícito", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true })], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes).toHaveLength(0);
    expect(r.detalhesPorFuncao[0].motivo_vazio).toContain("1 suspensos");
    expect(r.insights[0].excluidos.suspenso).toBe(1);
  });

  it("havendo elegível, o suspenso não é escalado", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true }), membro("livre")], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes.map((a) => a.membro_id)).toEqual(["livre"]);
    expect(r.alertas.some((a) => a.includes("suspenso"))).toBe(false);
  });

  it("2 vagas e 1 elegível: escala só o elegível e deixa 1 vaga", () => {
    const r = alocarMembros([funcao(2)], [membro("anderson", { suspenso: true }), membro("livre")], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes.map((a) => a.membro_id)).toEqual(["livre"]);
    expect(r.detalhesPorFuncao[0].alocados).toBe(1);
  });

  it("suspenso com indisponibilidade continua fora", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true })],
      [{ membro_id: "anderson", data: "2026-12-01" }], contexto, [], undefined, [], undefined);
    expect(r.alocacoes).toHaveLength(0);
  });

  it("suspenso sem vínculo com a função continua fora", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true, ministerio_ids: ["outro"] })], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes).toHaveLength(0);
  });

  it("suspenso não entra em nenhuma função, mesmo com várias vagas vazias", () => {
    const f2: FuncaoNecessaria = { ...funcao(1), ministerio_id: "min-b", ministerio_nome: "Ce. Leitores" } as FuncaoNecessaria;
    const a = membro("anderson", { suspenso: true, ministerio_ids: [MIN, "min-b"] });
    const r = alocarMembros([funcao(1), f2], [a], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes).toHaveLength(0);
  });
});
