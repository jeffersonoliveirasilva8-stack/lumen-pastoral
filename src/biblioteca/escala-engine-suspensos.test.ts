// @vitest-environment node
// Suspensos pela regra de presença (FASE 6C): só entram em último recurso, nunca à frente de elegíveis.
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

describe("suspensos como último recurso", () => {
  it("único candidato suspenso é escalado, com alerta", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true })], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes.map((a) => a.membro_id)).toEqual(["anderson"]);
    expect(r.alertas.some((a) => a.includes("suspenso") && a.includes("anderson"))).toBe(true);
  });

  it("havendo elegível, o suspenso não é escalado", () => {
    const r = alocarMembros([funcao(1)], [membro("anderson", { suspenso: true }), membro("livre")], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes.map((a) => a.membro_id)).toEqual(["livre"]);
    expect(r.alertas.some((a) => a.includes("suspenso"))).toBe(false);
  });

  it("2 vagas e 1 elegível: completa com o suspenso", () => {
    const r = alocarMembros([funcao(2)], [membro("anderson", { suspenso: true }), membro("livre")], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes.map((a) => a.membro_id).sort()).toEqual(["anderson", "livre"]);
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

  it("não escala o mesmo suspenso duas vezes no mesmo dia (outra função)", () => {
    const f2: FuncaoNecessaria = { ...funcao(1), ministerio_id: "min-b", ministerio_nome: "Ce. Leitores" } as FuncaoNecessaria;
    const a = membro("anderson", { suspenso: true, ministerio_ids: [MIN, "min-b"] });
    const r = alocarMembros([funcao(1), f2], [a], [], contexto, [], undefined, [], undefined);
    expect(r.alocacoes).toHaveLength(1);
  });
});
