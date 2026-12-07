// @vitest-environment node
// Paginação das consultas do motor: Supabase corta em "Max rows" (1000 em produção) sem avisar.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import { buscarTodasPaginas } from "./supabase-paginacao";

type Linha = { id: string; n: number };
const linhas = (total: number): Linha[] =>
  Array.from({ length: total }, (_, i) => ({ id: `id-${String(i).padStart(5, "0")}`, n: i }));

/** Simula o PostgREST: ordenado por id, corta em maxRows, conta pedidos. */
function clienteFalso(dados: Linha[], maxRows: number, falharNaPagina?: number) {
  let pedidos = 0;
  const montar = () => ({
    range: async (inicio: number, fim: number) => {
      pedidos++;
      if (falharNaPagina !== undefined && pedidos === falharNaPagina) {
        return { data: null, error: { message: "timeout" } };
      }
      const pedido = fim - inicio + 1;
      return { data: dados.slice(inicio, inicio + Math.min(pedido, maxRows)), error: null };
    },
  });
  return { montar, pedidos: () => pedidos };
}

describe("buscarTodasPaginas", () => {
  it("histórico com 1.703 linhas e Max rows 1000: traz todas, sem duplicar", async () => {
    const dados = linhas(1703);
    const c = clienteFalso(dados, 1000);
    const r = await buscarTodasPaginas<Linha>(c.montar);
    expect(r.length).toBe(1703);
    expect(new Set(r.map((l) => l.id)).size).toBe(1703);
    expect(r[1702].n).toBe(1702);
    expect(c.pedidos()).toBe(3); // 1000 + 703 + página vazia
  });

  it("Max rows menor que a página pedida (500 < 1000): não perde linhas", async () => {
    const dados = linhas(2500);
    const c = clienteFalso(dados, 500);
    const r = await buscarTodasPaginas<Linha>(c.montar);
    expect(r.map((l) => l.n)).toEqual(dados.map((l) => l.n));
  });

  it("exatamente 1000 linhas: confirma com página vazia em vez de parar cedo", async () => {
    const c = clienteFalso(linhas(1000), 1000);
    const r = await buscarTodasPaginas<Linha>(c.montar);
    expect(r.length).toBe(1000);
    expect(c.pedidos()).toBe(2);
  });

  it("remove duplicadas pela chave informada", async () => {
    const dados = [...linhas(3), ...linhas(3)].sort((a, b) => a.id.localeCompare(b.id));
    const c = clienteFalso(dados, 1000);
    const r = await buscarTodasPaginas<Linha>(c.montar, { chave: (l) => l.id });
    expect(r.length).toBe(3);
  });

  it("erro em qualquer página interrompe (nunca devolve lista parcial)", async () => {
    const c = clienteFalso(linhas(2500), 1000, 2);
    await expect(buscarTodasPaginas<Linha>(c.montar, { contexto: "Histórico" })).rejects.toThrow(/Histórico.*página 2.*timeout/);
  });

  it("lista vazia", async () => {
    const c = clienteFalso([], 1000);
    expect(await buscarTodasPaginas<Linha>(c.montar)).toEqual([]);
  });
});
