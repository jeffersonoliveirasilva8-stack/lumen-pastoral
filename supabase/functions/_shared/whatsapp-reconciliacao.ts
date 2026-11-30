// Regras puras da reconciliação de entrega do WhatsApp (sem rede, sem banco).
// Usadas pela edge function whatsapp-reconciliar e testadas em
// whatsapp-reconciliacao.test.ts (bun test).
//
// O notificationSrv responde 202 quando só GRAVA o pedido. O estado real
// (queued/sending/sent/failed/expired/unknown) só aparece em
// GET /notifications/{id}. "sent" lá significa "o provedor aceitou", não "lida".

export type EstadoSrv = "queued" | "sending" | "sent" | "failed" | "expired" | "unknown";
export type EntregaStatus = EstadoSrv | "parado";

/** Tempo máximo que um pedido pode ficar queued/sending antes de ser tratado como parado. */
export const LIMITE_PARADO_MS = 10 * 60 * 1000;

export type Decisao = {
  /** Valor a gravar em whatsapp_sends.entrega_status. */
  entrega: EntregaStatus;
  /** true = não precisa mais consultar este envio. */
  final: boolean;
  /** true = o aviso deve ser reenviado por e-mail/push. */
  precisaReserva: boolean;
};

const ESTADOS: readonly string[] = ["queued", "sending", "sent", "failed", "expired", "unknown"];

/** Valida o campo status devolvido pelo serviço; valor fora da lista vira null (ignorar). */
export function normalizarEstadoSrv(raw: unknown): EstadoSrv | null {
  return typeof raw === "string" && ESTADOS.includes(raw) ? (raw as EstadoSrv) : null;
}

export function decidirEntrega(estado: EstadoSrv, enviadoEmMs: number, agoraMs: number): Decisao {
  const idade = agoraMs - enviadoEmMs;
  switch (estado) {
    case "sent":
      return { entrega: "sent", final: true, precisaReserva: false };
    case "failed":
    case "expired":
      return { entrega: estado, final: true, precisaReserva: true };
    case "unknown":
      // O provedor pode ter aceitado: dá um tempo antes de usar a reserva.
      return idade >= LIMITE_PARADO_MS
        ? { entrega: "unknown", final: true, precisaReserva: true }
        : { entrega: "sending", final: false, precisaReserva: false };
    case "queued":
    case "sending":
    default:
      return idade >= LIMITE_PARADO_MS
        ? { entrega: "parado", final: true, precisaReserva: true }
        : { entrega: estado, final: false, precisaReserva: false };
  }
}

/** Texto da reserva: usa a mensagem original; se não foi guardada, um aviso genérico. */
export function textoReserva(mensagem: string | null | undefined): string {
  const m = (mensagem ?? "").trim();
  return m || "Você tem um novo aviso no Lumen Pastoral. Abra o portal para ver os detalhes.";
}

export function resumoPush(mensagem: string | null | undefined, max = 160): string {
  const t = textoReserva(mensagem).replace(/\s+/g, " ");
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}
