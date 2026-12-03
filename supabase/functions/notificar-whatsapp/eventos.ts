// Resolução, a partir do BANCO, dos avisos de coordenação de notificar-whatsapp.
//
// O navegador manda só { evento, ref_id }. Tudo o que vai na mensagem (nomes,
// escala, motivo, paróquia) é lido aqui com service_role — o texto vindo do
// cliente (`dados`) não é usado no fluxo central, para que ninguém consiga
// mandar WhatsApp com conteúdo arbitrário para a coordenação.
//
// Garantias antes de qualquer envio:
//   - autoria: quem chamou é o autor do evento (service_role pula a checagem)
//   - estado: a substituição/membro ainda está no estado que o evento descreve
//   - paróquia: escala, substituição e membros envolvidos são da mesma paróquia
//   - dados completos: falta de informação essencial ou erro de consulta
//     cancelam o envio (nunca sai mensagem com "—" no lugar de um dado)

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

/** Estados da substituição em que cada evento ainda faz sentido. */
export const ESTADOS_VALIDOS: Record<Exclude<EventoCoordenacao, "membro_pendente">, readonly string[]> = {
  nova_substituicao: ["solicitada", "com_voluntario"], // pedido ainda em aberto
  novo_voluntario:   ["com_voluntario"],               // voluntário registrado, aguardando aprovação
  recusa_escala:     ["solicitada", "com_voluntario"], // recusa gerou vaga ainda em aberto
};

export type EventoResolvido = {
  paroquiaId: string;
  eventoTipo: EventoTipo;
  eventoRefId: string;
  contexto: Record<string, unknown>;
  /** Autor do evento — não recebe aviso sobre a própria ação. */
  autorMembroId: string;
};

/**
 * Motivos de não envio:
 *   400 ref_invalido · 403 Forbidden · 404 *_nao_encontrad*
 *   409 estado_invalido / paroquia_divergente · 422 dados_incompletos
 *   500 erro_consulta (falha do banco — o chamador pode usar o fallback)
 */
export type ResolucaoErro = { erro: string; status: number; detalhe?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ErroResolucao extends Error {
  constructor(readonly r: ResolucaoErro) { super(r.erro); }
}

/** Executa a consulta e lança ErroResolucao em erro do Supabase. */
async function buscar<T>(
  rotulo: string,
  q: PromiseLike<{ data: T | null; error: { message: string } | null }>,
): Promise<T | null> {
  const { data, error } = await q;
  if (error) throw new ErroResolucao({ erro: "erro_consulta", status: 500, detalhe: `${rotulo}: ${error.message}` });
  return data;
}

function incompleto(campo: string): never {
  throw new ErroResolucao({ erro: "dados_incompletos", status: 422, detalhe: campo });
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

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
  if (!UUID_RE.test(refId)) return { erro: "ref_invalido", status: 400 };
  try {
    return evento === "membro_pendente"
      ? await resolverMembroPendente(db, refId, callerMembroIds, appUrl)
      : await resolverSubstituicao(db, evento, refId, callerMembroIds, appUrl);
  } catch (e) {
    if (e instanceof ErroResolucao) return e.r;
    return { erro: "erro_consulta", status: 500, detalhe: String(e) };
  }
}

function autorizado(callerMembroIds: string[] | null, id: string | null | undefined): boolean {
  return callerMembroIds === null || (!!id && callerMembroIds.includes(id));
}

async function resolverMembroPendente(
  db: SupabaseClient,
  refId: string,
  callerMembroIds: string[] | null,
  appUrl: string,
): Promise<EventoResolvido | ResolucaoErro> {
  const m = await buscar("membro", db
    .from("membros")
    .select("id, nome, email, paroquia_id, ativo")
    .eq("id", refId)
    .maybeSingle()) as { id: string; nome: string | null; email: string | null; paroquia_id: string | null; ativo: boolean } | null;
  if (!m) return { erro: "membro_nao_encontrado", status: 404 };
  if (!autorizado(callerMembroIds, m.id)) return { erro: "Forbidden", status: 403 };
  if (m.ativo !== true) return { erro: "estado_invalido", status: 409, detalhe: "membro inativo" };
  if (!m.paroquia_id) incompleto("membro.paroquia_id");
  const nome = texto(m.nome) ?? incompleto("membro.nome");
  const paroquiaNome = await nomeParoquia(db, m.paroquia_id);

  return {
    paroquiaId: m.paroquia_id,
    eventoTipo: EVENTOS_COORDENACAO.membro_pendente,
    eventoRefId: m.id,
    autorMembroId: m.id,
    contexto: {
      nome_membro:   nome,
      email:         texto(m.email) ?? undefined,
      paroquia_nome: paroquiaNome,
      link_painel:   `${appUrl}/membros`,
    },
  };
}

type SubRow = {
  id: string; paroquia_id: string | null; escala_membro_id: string | null;
  solicitante_id: string | null; substituto_id: string | null;
  motivo_solicitacao: string | null; status: string;
};

async function resolverSubstituicao(
  db: SupabaseClient,
  evento: Exclude<EventoCoordenacao, "membro_pendente">,
  refId: string,
  callerMembroIds: string[] | null,
  appUrl: string,
): Promise<EventoResolvido | ResolucaoErro> {
  const eventoTipo = EVENTOS_COORDENACAO[evento];
  const sub = await buscar("substituicao", db
    .from("substituicoes")
    .select("id, paroquia_id, escala_membro_id, solicitante_id, substituto_id, motivo_solicitacao, status")
    .eq("id", refId)
    .maybeSingle()) as SubRow | null;
  if (!sub) return { erro: "substituicao_nao_encontrada", status: 404 };

  // Autoria antes de revelar qualquer detalhe de estado
  const autorId = evento === "novo_voluntario" ? sub.substituto_id : sub.solicitante_id;
  if (!autorId || !autorizado(callerMembroIds, autorId)) return { erro: "Forbidden", status: 403 };

  if (!ESTADOS_VALIDOS[evento].includes(sub.status)) {
    return { erro: "estado_invalido", status: 409, detalhe: `substituicao.status=${sub.status}` };
  }
  if (!sub.paroquia_id) incompleto("substituicao.paroquia_id");
  if (!sub.escala_membro_id) incompleto("substituicao.escala_membro_id");

  const em = await buscar("escala_membro", db
    .from("escala_membros")
    .select("escala_id, ministerio_id, membro_id, status")
    .eq("id", sub.escala_membro_id)
    .maybeSingle()) as { escala_id: string | null; ministerio_id: string | null; membro_id: string | null; status: string | null } | null;
  if (!em) incompleto("escala_membro");
  if (!em.escala_id) incompleto("escala_membro.escala_id");
  if (!em.ministerio_id) incompleto("escala_membro.ministerio_id");
  if (evento === "recusa_escala" && em.status !== "recusado") {
    return { erro: "estado_invalido", status: 409, detalhe: `escala_membro.status=${em.status}` };
  }

  const esc = await buscar("escala", db
    .from("escalas")
    .select("titulo, data, hora_inicio, paroquia_id")
    .eq("id", em.escala_id)
    .maybeSingle()) as { titulo: string | null; data: string | null; hora_inicio: string | null; paroquia_id: string | null } | null;
  if (!esc) incompleto("escala");
  if (esc.paroquia_id && esc.paroquia_id !== sub.paroquia_id) {
    return { erro: "paroquia_divergente", status: 409, detalhe: "escala" };
  }
  const data = esc.data ? formatarData(esc.data) : null;
  if (!data) incompleto("escala.data");

  const min = await buscar("ministerio", db
    .from("ministerios")
    .select("nome")
    .eq("id", em.ministerio_id)
    .maybeSingle()) as { nome: string | null } | null;
  const ministerio = texto(min?.nome) ?? incompleto("ministerio.nome");

  const solicitante = await membroDaParoquia(db, sub.solicitante_id, sub.paroquia_id, "solicitante");
  const paroquiaNome = await nomeParoquia(db, sub.paroquia_id);

  const base = {
    escala:        texto(esc.titulo) ?? ministerio,
    data_escala:   data,
    hora_escala:   esc.hora_inicio ? formatarHora(esc.hora_inicio) : undefined,
    ministerio,
    paroquia_nome: paroquiaNome,
    link_painel:   `${appUrl}/substituicoes`,
  };

  if (evento === "nova_substituicao") {
    return {
      paroquiaId: sub.paroquia_id, eventoTipo, eventoRefId: sub.id, autorMembroId: autorId,
      contexto: { ...base, nome_solicitante: solicitante, motivo: texto(sub.motivo_solicitacao) ?? undefined },
    };
  }
  if (evento === "recusa_escala") {
    return {
      paroquiaId: sub.paroquia_id, eventoTipo, eventoRefId: sub.id, autorMembroId: autorId,
      contexto: { ...base, nome_membro: solicitante, motivo: texto(sub.motivo_solicitacao) ?? undefined },
    };
  }
  // novo_voluntario: dedup por (substituição, voluntário) — se o 1º voluntário
  // sair e outro entrar, a coordenação é avisada de novo.
  const voluntario = await membroDaParoquia(db, autorId, sub.paroquia_id, "voluntario");
  return {
    paroquiaId: sub.paroquia_id,
    eventoTipo,
    eventoRefId: await uuidDeterministico("novo_voluntario", sub.id, autorId),
    autorMembroId: autorId,
    contexto: { ...base, nome_solicitante: solicitante, nome_voluntario: voluntario },
  };
}

/** "YYYY-MM-DD" → "DD/MM/YYYY"; null se fora do formato. */
export function formatarData(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** "HH:MM:SS" → "HH:MM". */
export function formatarHora(h: string): string {
  return (h ?? "").slice(0, 5);
}

/** Nome do membro, exigindo que exista e seja da mesma paróquia. */
async function membroDaParoquia(
  db: SupabaseClient, id: string | null, paroquiaId: string, rotulo: string,
): Promise<string> {
  if (!id) incompleto(rotulo);
  const m = await buscar(rotulo, db
    .from("membros")
    .select("nome, paroquia_id")
    .eq("id", id)
    .maybeSingle()) as { nome: string | null; paroquia_id: string | null } | null;
  if (!m) incompleto(rotulo);
  if (m.paroquia_id !== paroquiaId) {
    throw new ErroResolucao({ erro: "paroquia_divergente", status: 409, detalhe: rotulo });
  }
  return texto(m.nome) ?? incompleto(`${rotulo}.nome`);
}

async function nomeParoquia(db: SupabaseClient, id: string): Promise<string> {
  const p = await buscar("paroquia", db
    .from("paroquias")
    .select("nome")
    .eq("id", id)
    .maybeSingle()) as { nome: string | null } | null;
  return texto(p?.nome) ?? incompleto("paroquia.nome");
}

/**
 * Push à coordenação (só recusa_escala e membro_pendente — os demais já têm
 * push pelos triggers da migration 161). Texto montado com dados do banco.
 */
export function montarPushCoordenacao(
  evento: EventoCoordenacao,
  ctx: Record<string, unknown>,
): { title: string; body: string; url: string } | null {
  const t = (k: string) => (typeof ctx[k] === "string" ? (ctx[k] as string) : "");
  if (evento === "recusa_escala") {
    return {
      title: `🚫 ${t("nome_membro")} recusou a escala`,
      body:  `${t("escala")} · ${t("ministerio")}`,
      url:   "/substituicoes",
    };
  }
  if (evento === "membro_pendente") {
    return {
      title: "👥 Novo membro aguardando aprovação",
      body:  `${t("nome_membro")} · ${t("paroquia_nome")}`,
      url:   "/membros",
    };
  }
  return null;
}
