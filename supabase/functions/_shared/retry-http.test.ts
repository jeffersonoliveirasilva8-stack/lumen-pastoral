// Executar: bun test supabase/functions/_shared/retry-http.test.ts
import { describe, expect, test } from "bun:test";
import { comRetry, deveRepetir, esperaMs } from "./retry-http.ts";

const sem = async () => {};
const resp = (s: number, h: Record<string, string> = {}) => new Response("{}", { status: s, headers: h });

describe("comRetry", () => {
  test("429 e depois sucesso: repete e devolve o sucesso", async () => {
    const respostas = [resp(429), resp(429), resp(200)];
    let n = 0;
    const esperas: number[] = [];
    const r = await comRetry(async () => respostas[n++], { dormir: async (ms) => { esperas.push(ms); }, aleatorio: () => 0 });
    expect(r.status).toBe(200);
    expect(n).toBe(3);
    expect(esperas).toEqual([400, 800]);
  });
  test("respeita Retry-After", async () => {
    let n = 0;
    const esperas: number[] = [];
    await comRetry(async () => (n++ === 0 ? resp(429, { "retry-after": "2" }) : resp(200)), { dormir: async (ms) => { esperas.push(ms); }, aleatorio: () => 0 });
    expect(esperas).toEqual([2000]);
  });
  test("esgota as tentativas e devolve o último 429", async () => {
    let n = 0;
    const r = await comRetry(async () => { n++; return resp(429); }, { dormir: sem, max: 3 });
    expect(r.status).toBe(429);
    expect(n).toBe(3);
  });
  test("erro de cliente (400/401/422) não repete", async () => {
    for (const s of [400, 401, 403, 422]) {
      let n = 0;
      const r = await comRetry(async () => { n++; return resp(s); }, { dormir: sem });
      expect(r.status).toBe(s);
      expect(n).toBe(1);
    }
  });
  test("5xx repete; falha de rede repete e depois propaga", async () => {
    let n = 0;
    expect((await comRetry(async () => (n++ === 0 ? resp(503) : resp(200)), { dormir: sem })).status).toBe(200);
    let m = 0;
    await expect(comRetry(async () => { m++; throw new Error("rede"); }, { dormir: sem, max: 2 })).rejects.toThrow("rede");
    expect(m).toBe(2);
  });
  test("deveRepetir e espera máxima", () => {
    expect(deveRepetir(429)).toBe(true);
    expect(deveRepetir(500)).toBe(true);
    expect(deveRepetir(200)).toBe(false);
    expect(deveRepetir(404)).toBe(false);
    expect(esperaMs(10, null, () => 0)).toBe(5000);
    expect(esperaMs(1, "99", () => 0)).toBe(10_000);
  });
});
