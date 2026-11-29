// Resolução, a partir do BANCO, dos avisos de coordenação de notificar-whatsapp.
//
// O navegador manda só { evento, ref_id }. Tudo o que vai na mensagem (nomes,
// escala, motivo, paróquia) é lido aqui com service_role — o texto vindo do
// cliente (`dados`) não é usado no fluxo central, para que ninguém consiga
// mandar WhatsApp com conteúdo arbitrário para a coordenação.
//
// Também confere que quem chamou é o autor do evento (solicitante, voluntário
// ou o próprio membro novo). Chamadas com service_role pulam essa checagem.

import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type EventoTipo } from "../_shared/whatsapp-contracts.ts";
import { uuidDeterministico } from "../_shared/coord-whatsapp.ts";

export const EVENTOS_COORDENACAO = {
  nova_substituicao: "coord_nova_substituicao",
  novo_voluntario:   "coord_novo_voluntario",
  membro_pendente:   "coord_membro_pendente",
  recusa_escala:     "coord_recusa_escala",
} as const satisfies Record<string, EventoTipo>;

export type EventoCoordenacao = keyof typeof EVENTOS_COORDENACAO;

export function isEventoCoordenacao(e: string): e is EventoCoordenacao {
  return Object.prototype.hasOwnProperty.call(EVENTOS_COORDENACAO, e);
}

export type EventoResolvido = {
  paroquiaId: string;
  eventoTipo: EventoTipo;
  eventoRefId: string;
  contexto: Record<string, unknown>;
  /** Autor do evento — não recebe aviso sobre a própria ação. */
  autorMembroId: string;
};

export type ResolucaoErro = { erro: string; status: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param callerMembroIds membros.id do usuário que chamou; null = service_role
 *                        (sem checagem de autoria).
 */
export async function resolverEvento(
  db: SupabaseClient,
  evento: EventoCoordenacao,
  refId: string,
  callerMembroIds: string[] | null,
  appUrl: string,
): Promise<EventoResolvido | ResolucaoErro> {
  if (!UUID_RE.test(refId)) return { erro: "ref_id inválido", status: 400 };
  const eventoTipo = EVENTOS_COORDENACAO[evento];
  const autorizado = (id: string | null | undefined) =>
    callerMembroIds === null || (!!id && callerMembroIds.includes(id));

  if (evento === "membro_pendente") {
    const { data: m } = await db
      .from("membros")
      .select("id, nome, email, paroquia_id")
      .eq("id", refId)
      .maybeSingle();
    if (!m) return { erro: "membro_nao_encontrado", status: 404 };
    if (!autorizado(m.id)) return { erro: "Forbidden", status: 403 };
    const paroquiaNome = await nomeParoquia(db, m.paroquia_id);
    return {
      paroquiaId: m.paroquia_id,
      eventoTipo,
      eventoRefId: m.id,
      autorMembroId: m.id,
      contexto: {
        nome_membro:   m.nome ?? "—",
        email:         m.email ?? undefined,
        paroquia_nome: paroquiaNome,
        link_painel:   `${appUrl}/membros`,
      },
    };
  }

  // Demais eventos partem de uma substituição
  const { data: sub } = await db
    .from("substituicoes")
    .select("id, paroquia_id, escala_membro_id, solicitante_id, substituto_id, motivo_solicitacao, status")
    .eq("id", refId)
    .maybeSingle();
  if (!sub) return { erro: "substituicao_nao_encontrada", status: 404 };

  const autorId = evento === "novo_voluntario" ? sub.substituto_id : sub.solicitante_id;
  if (!autorId) return { erro: "substituicao_sem_voluntario", status: 409 };
  if (!autorizado(autorId)) return { erro: "Forbidden", status: 403 };

  const { data: em } = await db
    .from("escala_membros")
    .select("escala_id, ministerio_id")
    .eq("id", sub.escala_membro_id)
    .maybeSingle();
  const { data: esc } = em?.escala_id
    ? await db.from("escalas").select("titulo, data, hora_inicio").eq("id", em.escala_id).maybeSingle()
    : { data: null };
  const { data: min } = em?.ministerio_id
    ? await db.from("ministerios").select("nome").eq("id", em.ministerio_id).maybeSingle()
    : { data: null };

  const solicitante = await nomeMembro(db, sub.solicitante_id);
  const paroquiaNome = await nomeParoquia(db, sub.paroquia_id);

  const base = {
    escala:        esc?.titulo || "Escala",
    data_escala:   esc?.data ? formatarData(esc.data) : "—",
    hora_escala:   esc?.hora_inicio ? formatarHora(esc.hora_inicio) : undefined,
    ministerio:    min?.nome ?? "—",
    paroquia_nome: paroquiaNome,
    link_painel:   `${appUrl}/substituicoes`,
  };

  if (evento === "nova_substituicao") {
    return {
      paroquiaId: sub.paroquia_id, eventoTipo, eventoRefId: sub.id, autorMembroId: autorId,
      contexto: { ...base, nome_solicitante: solicitante, motivo: sub.motivo_solicitacao ?? undefined },
    };
  }
  if (evento === "recusa_escala") {
    return {
      paroquiaId: sub.paroquia_id, eventoTipo, eventoRefId: sub.id, autorMembroId: autorId,
      contexto: { ...base, nome_membro: solicitante, motivo: sub.motivo_solicitacao ?? undefined },
    };
  }
  // novo_voluntario: dedup por (substituição, voluntário) — se o 1º voluntário
  // sair e outro entrar, a coordenação é avisada de novo.
  const voluntario = await nomeMembro(db, autorId);
  return {
    paroquiaId: sub.paroquia_id,
    eventoTipo,
    eventoRefId: await uuidDeterministico("novo_voluntario", sub.id, autorId),
    autorMembroId: autorId,
    contexto: { ...base, nome_solicitante: solicitante, nome_voluntario: voluntario },
  };
}

/** "YYYY-MM-DD" → "DD/MM/YYYY"; devolve o texto original se fora do formato. */
export function formatarData(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || "—");
}

/** "HH:MM:SS" → "HH:MM". */
export function formatarHora(h: string): string {
  return (h ?? "").slice(0, 5);
}

async function nomeMembro(db: SupabaseClient, id: string | null): Promise<string> {
  if (!id) return "—";
  const { data } = await db.from("membros").select("nome").eq("id", id).maybeSingle();
  return data?.nome ?? "—";
}

async function nomeParoquia(db: SupabaseClient, id: string | null): Promise<string> {
  if (!id) return "paróquia";
  const { data } = await db.from("paroquias").select("nome").eq("id", id).maybeSingle();
  return data?.nome ?? "paróquia";
}
