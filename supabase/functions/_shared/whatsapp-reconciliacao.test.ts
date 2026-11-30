// Executar: bun test supabase/functions/_shared/whatsapp-reconciliacao.test.ts
import { describe, expect, test } from "bun:test";
import {
  LIMITE_PARADO_MS,
  decidirEntrega,
  normalizarEstadoSrv,
  resumoPush,
  textoReserva,
} from "./whatsapp-reconciliacao.ts";

const agora = Date.parse("2026-11-30T15:00:00Z");
const recente = agora - 30_000;
const antigo = agora - LIMITE_PARADO_MS - 1000;

describe("decidirEntrega", () => {
  test("sent é final e sem reserva", () => {
    expect(decidirEntrega("sent", recente, agora)).toEqual({ entrega: "sent", final: true, precisaReserva: false });
  });
  test("failed e expired disparam a reserva na hora", () => {
    expect(decidirEntrega("failed", recente, agora)).toEqual({ entrega: "failed", final: true, precisaReserva: true });
    expect(decidirEntrega("expired", recente, agora)).toEqual({ entrega: "expired", final: true, precisaReserva: true });
  });
  test("queued/sending recente continua sendo consultado", () => {
    expect(decidirEntrega("queued", recente, agora)).toEqual({ entrega: "queued", final: false, precisaReserva: false });
    expect(decidirEntrega("sending", recente, agora)).toEqual({ entrega: "sending", final: false, precisaReserva: false });
  });
  test("queued/sending além do limite vira 'parado' com reserva", () => {
    expect(decidirEntrega("queued", antigo, agora)).toEqual({ entrega: "parado", final: true, precisaReserva: true });
    expect(decidirEntrega("sending", antigo, agora)).toEqual({ entrega: "parado", final: true, precisaReserva: true });
  });
  test("unknown espera o limite antes da reserva", () => {
    expect(decidirEntrega("unknown", recente, agora)).toEqual({ entrega: "sending", final: false, precisaReserva: false });
    expect(decidirEntrega("unknown", antigo, agora)).toEqual({ entrega: "unknown", final: true, precisaReserva: true });
  });
  test("exatamente no limite já conta como parado", () => {
    expect(decidirEntrega("queued", agora - LIMITE_PARADO_MS, agora).entrega).toBe("parado");
  });
});

describe("normalizarEstadoSrv", () => {
  test("aceita só estados conhecidos", () => {
    expect(normalizarEstadoSrv("failed")).toBe("failed");
    expect(normalizarEstadoSrv("delivered")).toBeNull();
    expect(normalizarEstadoSrv(undefined)).toBeNull();
    expect(normalizarEstadoSrv(42)).toBeNull();
  });
});

describe("textos da reserva", () => {
  test("usa a mensagem original", () => {
    expect(textoReserva("  Escala publicada  ")).toBe("Escala publicada");
  });
  test("cai no texto genérico quando não há mensagem", () => {
    expect(textoReserva(null)).toContain("novo aviso");
    expect(textoReserva("   ")).toContain("novo aviso");
  });
  test("resumo do push é truncado e sem quebras de linha", () => {
    const r = resumoPush("a\nb ".repeat(100), 50);
    expect(r.length).toBeLessThanOrEqual(50);
    expect(r.includes("\n")).toBe(false);
    expect(r.endsWith("…")).toBe(true);
  });
});
