// Executar: bun test supabase/functions/_shared/whatsapp-reconciliacao.test.ts
import { describe, expect, test } from "bun:test";
import {
  BACKOFF_RESERVA_MIN,
  LIMITE_PARADO_MS,
  MAX_TENTATIVAS_RESERVA,
  decidirEntrega,
  decidirReserva,
  proximaTentativaEm,
  normalizarEstadoSrv,
  resumoPush,
  textoReserva,
} from "./whatsapp-reconciliacao.ts";

const agora = Date.parse("2026-11-30T15:00:00Z");
const recente = agora - 30_000;
const antigo = agora - LIMITE_PARADO_MS - 1000;

describe("decidirEntrega", () => {
  test("sent é final e sem reserva", () => {
    expect(decidirEntrega("sent", recente, agora)).toEqual({ entrega: "aceito_provedor", final: true, precisaReserva: false });
  });
  test("failed e expired disparam a reserva na hora", () => {
    expect(decidirEntrega("failed", recente, agora)).toEqual({ entrega: "falhou", final: true, precisaReserva: true });
    expect(decidirEntrega("expired", recente, agora)).toEqual({ entrega: "expirou", final: true, precisaReserva: true });
  });
  test("queued/sending recente continua sendo consultado", () => {
    expect(decidirEntrega("queued", recente, agora)).toEqual({ entrega: "na_fila", final: false, precisaReserva: false });
    expect(decidirEntrega("sending", recente, agora)).toEqual({ entrega: "enviando", final: false, precisaReserva: false });
  });
  test("queued/sending além do limite vira 'parado' com reserva", () => {
    expect(decidirEntrega("queued", antigo, agora)).toEqual({ entrega: "parado", final: true, precisaReserva: true });
    expect(decidirEntrega("sending", antigo, agora)).toEqual({ entrega: "parado", final: true, precisaReserva: true });
  });
  test("unknown espera o limite antes da reserva", () => {
    expect(decidirEntrega("unknown", recente, agora)).toEqual({ entrega: "enviando", final: false, precisaReserva: false });
    expect(decidirEntrega("unknown", antigo, agora)).toEqual({ entrega: "incerto", final: true, precisaReserva: true });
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

describe("decidirReserva", () => {
  test("e-mail e push falharam: continua pendente (não conclui)", () => {
    expect(decidirReserva("falhou", "falhou", 1)).toEqual({ status: "pendente", canaisAceitos: [] });
  });
  test("só um canal aceitou: conclui com esse canal", () => {
    expect(decidirReserva("enviado", "falhou", 1)).toEqual({ status: "concluida", canaisAceitos: ["email"] });
    expect(decidirReserva("falhou", "enviado", 1)).toEqual({ status: "concluida", canaisAceitos: ["push"] });
    expect(decidirReserva("enviado", "enviado", 1).canaisAceitos).toEqual(["email", "push"]);
  });
  test("sem nenhum destino: falha de imediato", () => {
    expect(decidirReserva("sem_destino", "sem_destino", 1).status).toBe("falhou");
  });
  test("sem destino num canal e falha no outro: tenta de novo", () => {
    expect(decidirReserva("sem_destino", "falhou", 1).status).toBe("pendente");
    expect(decidirReserva("sem_segredo", "sem_destino", 1).status).toBe("pendente");
  });
  test("esgotadas as tentativas: falha definitiva", () => {
    expect(decidirReserva("falhou", "falhou", MAX_TENTATIVAS_RESERVA - 1).status).toBe("pendente");
    expect(decidirReserva("falhou", "falhou", MAX_TENTATIVAS_RESERVA).status).toBe("falhou");
  });
});

describe("proximaTentativaEm", () => {
  test("espera cresce a cada tentativa e satura no último valor", () => {
    expect(proximaTentativaEm(1, 0)).toBe(BACKOFF_RESERVA_MIN[0] * 60_000);
    expect(proximaTentativaEm(3, 0)).toBe(BACKOFF_RESERVA_MIN[2] * 60_000);
    expect(proximaTentativaEm(99, 0)).toBe(BACKOFF_RESERVA_MIN[BACKOFF_RESERVA_MIN.length - 1] * 60_000);
  });
});
