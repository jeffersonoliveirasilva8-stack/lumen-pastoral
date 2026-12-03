// Regras puras da reconciliação de entrega do WhatsApp (sem rede, sem banco).
// Usadas pela edge function whatsapp-reconciliar e testadas em
// whatsapp-reconciliacao.test.ts (bun test).
//
// O notificationSrv responde 202 quando só GRAVA o pedido. O estado real
// (queued/sending/sent/failed/expired/unknown) só aparece em
// GET /notifications/{id}. "sent" lá significa "o provedor aceitou", não "lida".

/** Estados devolvidos pelo notificationSrv. */
export type EstadoSrv = "queued" | "sending" | "sent" | "failed" | "expired" | "unknown";

/**
 * Valores gravados em whatsapp_sends.entrega_status (nomes em português para não
 * confundir com whatsapp_sends.status = 'sent'):
 *   na_fila / enviando   — o serviço ainda não terminou;
 *   aceito_provedor      — o WhatsApp aceitou a submissão. NÃO é confirmação de que a
 *                          mensagem chegou ao celular nem de que foi lida (o serviço
 *                          não informa isso);
 *   falhou / expirou     — falha confirmada pelo serviço;
 *   incerto              — o serviço não sabe dizer se saiu;
 *   parado               — ficou na fila além do limite.
 */
export type EntregaStatus =
  | "na_fila" | "enviando" | "aceito_provedor" | "falhou" | "expirou" | "incerto" | "parado";

/** Máximo de tentativas da reserva (e-mail/push) por envio. */
export const MAX_TENTATIVAS_RESERVA = 5;
/** Espera (minutos) antes de cada nova tentativa: depois da 1ª falha 2 min, da 2ª 5 min… */
export const BACKOFF_RESERVA_MIN = [2, 5, 15, 30, 60];

export function proximaTentativaEm(tentativa: number, agoraMs: number): number {
  const i = Math.min(Math.max(tentativa, 1), BACKOFF_RESERVA_MIN.length) - 1;
  return agoraMs + BACKOFF_RESERVA_MIN[i] * 60_000;
}

export type ResultadoCanal = "enviado" | "falhou" | "sem_destino" | "sem_segredo";

export type DecisaoReserva = {
  /** 'concluida' = pelo menos um canal aceitou; 'falhou' = não vai mais tentar; 'pendente' = tentará de novo. */
  status: "concluida" | "falhou" | "pendente";
  canaisAceitos: string[];
};

/**
 * A reserva só é "concluída" quando pelo menos um canal ACEITOU o envio. Sem nenhum
 * canal aceito, fica pendente (com novas tentativas) até acabar o número de tentativas,
 * ou falha de imediato quando o membro não tem nenhum destino (sem e-mail e sem push).
 */
export function decidirReserva(email: ResultadoCanal, push: ResultadoCanal, tentativa: number): DecisaoReserva {
  const canaisAceitos = [email === "enviado" ? "email" : "", push === "enviado" ? "push" : ""].filter(Boolean);
  if (canaisAceitos.length > 0) return { status: "concluida", canaisAceitos };
  if (email === "sem_destino" && push === "sem_destino") return { status: "falhou", canaisAceitos };
  if (tentativa >= MAX_TENTATIVAS_RESERVA) return { status: "falhou", canaisAceitos };
  return { status: "pendente", canaisAceitos };
}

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
      // Aceito pelo provedor: o serviço não confirma chegada nem leitura.
      return { entrega: "aceito_provedor", final: true, precisaReserva: false };
    case "failed":
      return { entrega: "falhou", final: true, precisaReserva: true };
    case "expired":
      return { entrega: "expirou", final: true, precisaReserva: true };
    case "unknown":
      // O provedor pode ter aceitado: dá um tempo antes de usar a reserva.
      return idade >= LIMITE_PARADO_MS
        ? { entrega: "incerto", final: true, precisaReserva: true }
        : { entrega: "enviando", final: false, precisaReserva: false };
    case "queued":
    case "sending":
    default:
      return idade >= LIMITE_PARADO_MS
        ? { entrega: "parado", final: true, precisaReserva: true }
        : { entrega: estado === "queued" ? "na_fila" : "enviando", final: false, precisaReserva: false };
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
