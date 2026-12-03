// Núcleo da reconciliação de entrega do WhatsApp (injeção de dependências para
// poder ser testado sem Deno, rede ou banco). Usado por whatsapp-reconciliar/index.ts.
// Testes: bun test supabase/functions/_shared/whatsapp-reconciliar-core.test.ts
//
// Garantias da reserva (e-mail/push):
//  - só é "concluída" quando pelo menos um canal ACEITOU o envio (e-mail: resposta ok;
//    push: pelo menos uma inscrição recebeu);
//  - sem canal aceito, fica pendente e tenta de novo (até MAX_TENTATIVAS_RESERVA, com
//    espera crescente); acabando as tentativas, vira 'falhou' e a coordenação é avisada;
//  - cada tentativa é "reservada" no banco ANTES de enviar (trava otimista), então uma
//    falha ao gravar o resultado nunca gera loop de reenvio;
//  - o resultado de cada canal fica gravado (reserva_email_status / reserva_push_status);
//  - se a última tentativa chamou os canais mas o resultado não foi gravado, a linha fica
//    'pendente' com tentativas = máximo: a fase de recuperação a marca 'incerta' e avisa a
//    coordenação (não se sabe se o aviso saiu).
//
// RISCO CONHECIDO — duplicidade (entrega "pelo menos uma vez", NÃO "exatamente uma vez"):
//  quando o e-mail/push ACEITA a mensagem mas o banco não consegue gravar o resultado, a
//  linha continua 'pendente' e, passada a espera, o mesmo aviso pode ser reenviado (membro
//  recebe 2 e-mails/pushes). A trava otimista (tentativa gravada ANTES de enviar + espera
//  crescente + máximo de 5) evita repetição imediata e loops, mas não elimina o caso. Preferimos
//  duplicar a perder um aviso. Sem chave de idempotência nos canais, não há como garantir mais.
//
// Segredos: send-email e send-push só aceitam INTERNAL_EMAIL_SECRET / INTERNAL_PUSH_SECRET das
// variáveis de ambiente. Por isso o reconciliador lê SÓ do ambiente (sem fallback para
// _push_config): segredo ausente = 'sem_segredo', sem chamar a função e sem 401 enganoso.

import {
  MAX_TENTATIVAS_RESERVA,
  decidirEntrega,
  decidirReserva,
  normalizarEstadoSrv,
  proximaTentativaEm,
  resumoPush,
  textoReserva,
  type ResultadoCanal,
} from "./whatsapp-reconciliacao.ts";

const MAX_VERIFICAR   = 40;       // envios consultados por execução
const MAX_RESERVAS    = 20;       // reservas processadas por execução
const JANELA_MS       = 24 * 60 * 60 * 1000; // o notificationSrv expira pedidos em 24 h
export const ALERTA_TITULO         = "WhatsApp não está entregando avisos";
export const ALERTA_CRITICO_TITULO = "Avisos não chegaram por nenhum canal";
export const ALERTA_INCERTO_TITULO  = "Não foi possível confirmar o reenvio de avisos";
const ALERTA_JANELA_MS = 6 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Envio = {
  id: string;
  membro_id: string;
  paroquia_id: string;
  evento_tipo: string;
  provider_ref: string | null;
  mensagem: string | null;
  enviado_em: string | null;
  entrega_status: string | null;
  reserva_tentativas: number | null;
};

// deno-lint-ignore no-explicit-any
export type Admin = any;

export type Deps = {
  admin: Admin;
  fetchFn: typeof fetch;
  supabaseUrl: string;
  srvUrl: string;
  srvKey: string;
  anonKey: string;
  agora: number;
  /** Lê uma variável de ambiente (só ambiente: é o único lugar que send-email/send-push leem). */
  getEnv: (nome: string) => string | null;
};

export type Resumo = {
  verificados: number;
  finais: number;
  /** Reservas concluídas (pelo menos um canal aceitou). */
  reservas: number;
  /** Tentativas de reserva em que nenhum canal aceitou e haverá nova tentativa. */
  reservasPendentes: number;
  /** Reservas definitivamente sem canal (esgotou tentativas ou sem destino). */
  reservasFalhas: number;
  /** Reservas marcadas 'incerta': canais chamados na última tentativa, resultado não gravado. */
  reservasIncertas: number;
  /** Resultados que não conseguiram ser gravados no banco. */
  falhasRegistro: number;
  alertas: number;
  /** Só presença (nunca o valor) dos segredos usados para chamar send-email/send-push. */
  segredos: { email: boolean; push: boolean };
};

const COLUNAS = "id, membro_id, paroquia_id, evento_tipo, provider_ref, mensagem, enviado_em, entrega_status, reserva_tentativas";

export async function reconciliar(deps: Deps): Promise<Resumo> {
  const { admin, fetchFn, supabaseUrl, srvUrl, srvKey, anonKey, agora } = deps;
  const desde = new Date(agora - JANELA_MS).toISOString();
  const emailSecret = deps.getEnv("INTERNAL_EMAIL_SECRET");
  const pushSecret  = deps.getEnv("INTERNAL_PUSH_SECRET");
  const resumo: Resumo = {
    verificados: 0, finais: 0, reservas: 0, reservasPendentes: 0, reservasFalhas: 0, reservasIncertas: 0,
    falhasRegistro: 0, alertas: 0, segredos: { email: !!emailSecret, push: !!pushSecret },
  };

  // ── 1. Estado real dos envios recentes ──────────────────────────────────────
  if (srvUrl && srvKey) {
    const { data: pendentes, error } = await admin
      .from("whatsapp_sends")
      .select(COLUNAS)
      .eq("status", "sent")
      .not("provider_ref", "is", null)
      .is("reserva_status", null)
      .or("entrega_status.is.null,entrega_status.in.(na_fila,enviando)")
      .gte("enviado_em", desde)
      .order("enviado_em", { ascending: true })
      .limit(MAX_VERIFICAR);
    if (error) console.error("[reconciliar] consulta de pendentes falhou:", error.message);

    for (const e of (pendentes ?? []) as Envio[]) {
      resumo.verificados++;
      const ref = e.provider_ref ?? "";
      if (!UUID_RE.test(ref)) {
        // Envio simulado/sem código real: nada a consultar.
        await admin.from("whatsapp_sends").update({ entrega_status: "aceito_provedor", entrega_verificada_em: new Date().toISOString() }).eq("id", e.id);
        resumo.finais++;
        continue;
      }
      let estado: ReturnType<typeof normalizarEstadoSrv> = null;
      try {
        const r = await fetchFn(`${srvUrl}/notifications/${ref}`, {
          headers: { Authorization: `Bearer ${srvKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        if (r.status === 404) estado = "unknown";
        else if (r.ok) estado = normalizarEstadoSrv(((await r.json()) as { status?: unknown }).status);
        else console.warn("[reconciliar] notificationSrv respondeu HTTP", r.status);
      } catch (err) {
        console.warn("[reconciliar] consulta ao notificationSrv falhou:", String(err));
      }
      if (!estado) continue; // serviço indisponível/resposta estranha: tenta de novo na próxima execução

      const d = decidirEntrega(estado, e.enviado_em ? Date.parse(e.enviado_em) : agora, agora);
      const patch: Record<string, unknown> = { entrega_status: d.entrega, entrega_verificada_em: new Date().toISOString() };
      if (d.precisaReserva) patch.reserva_status = "pendente";
      const { error: upErr } = await admin.from("whatsapp_sends").update(patch).eq("id", e.id);
      if (upErr) { console.error("[reconciliar] update entrega falhou:", upErr.message); resumo.falhasRegistro++; continue; }
      if (d.final) resumo.finais++;
    }
  } else {
    console.error("[reconciliar] NOTIFICATION_SRV_URL/KEY ausentes: só a reserva será processada.");
  }

  // ── 2. Reserva por e-mail/push ──────────────────────────────────────────────
  const { data: devidos, error: errRes } = await admin
    .from("whatsapp_sends")
    .select(COLUNAS)
    .eq("reserva_status", "pendente")
    .lt("reserva_tentativas", MAX_TENTATIVAS_RESERVA)
    .or(`reserva_proxima_em.is.null,reserva_proxima_em.lte.${new Date(agora).toISOString()}`)
    .gte("enviado_em", desde)
    .order("enviado_em", { ascending: true })
    .limit(MAX_RESERVAS);
  if (errRes) console.error("[reconciliar] consulta de reservas falhou:", errRes.message);

  const porParoquia = new Map<string, { concluidas: number; falhas: number; incertas: number }>();
  const conta = (p: string) => porParoquia.get(p) ?? porParoquia.set(p, { concluidas: 0, falhas: 0, incertas: 0 }).get(p)!;

  for (const e of (devidos ?? []) as Envio[]) {
    const anteriores = e.reserva_tentativas ?? 0;
    const tentativa = anteriores + 1;

    // Trava otimista: registra a tentativa (e a próxima janela) ANTES de enviar.
    // Se não conseguir registrar, não envia — evita duplicar e-mail/push em loop.
    const { data: travado, error: travaErr } = await admin
      .from("whatsapp_sends")
      .update({ reserva_tentativas: tentativa, reserva_proxima_em: new Date(proximaTentativaEm(tentativa, agora)).toISOString() })
      .eq("id", e.id)
      .eq("reserva_status", "pendente")
      .eq("reserva_tentativas", anteriores)
      .select("id");
    if (travaErr || !travado || travado.length === 0) {
      if (travaErr) { console.error("[reconciliar] não registrou a tentativa", e.id, travaErr.message); resumo.falhasRegistro++; }
      continue;
    }

    const { data: m } = await admin.from("membros").select("nome, email, auth_user_id, paroquias(nome)").eq("id", e.membro_id).maybeSingle();
    const paroquiaNome = ((m?.paroquias as { nome?: string } | null)?.nome ?? "Pastoral") as string;
    const erros: string[] = [];

    // E-mail
    let email: ResultadoCanal;
    if (!m?.email) email = "sem_destino";
    else if (!emailSecret) email = "sem_segredo";
    else {
      try {
        const r = await fetchFn(`${supabaseUrl}/functions/v1/send-email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${anonKey}`, apikey: anonKey, "x-email-secret": emailSecret },
          body: JSON.stringify({ template: "aviso_reserva", to: m.email, nome: m.nome ?? "", paroquia: paroquiaNome, mensagem: textoReserva(e.mensagem) }),
          signal: AbortSignal.timeout(15_000),
        });
        const corpo = await r.json().catch(() => ({})) as { ok?: boolean };
        email = r.ok && corpo.ok === true ? "enviado" : "falhou";
        if (email === "falhou") erros.push(`email: HTTP ${r.status}`);
      } catch (err) { email = "falhou"; erros.push(`email: ${String(err).slice(0, 80)}`); }
    }

    // Push: send-push responde 200 mesmo sem inscrição; só vale se alguém recebeu.
    let push: ResultadoCanal;
    if (!m?.auth_user_id) push = "sem_destino";
    else if (!pushSecret) push = "sem_segredo";
    else {
      try {
        const r = await fetchFn(`${supabaseUrl}/functions/v1/send-push`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${anonKey}`, apikey: anonKey, "x-push-secret": pushSecret },
          body: JSON.stringify({ user_ids: [m.auth_user_id], title: "Aviso do Lumen", body: resumoPush(e.mensagem), url: "/portal-membro" }),
          signal: AbortSignal.timeout(15_000),
        });
        const corpo = await r.json().catch(() => ({})) as { sent?: number; failed?: number };
        if (!r.ok) { push = "falhou"; erros.push(`push: HTTP ${r.status}`); }
        else if ((corpo.sent ?? 0) > 0) push = "enviado";
        else if ((corpo.failed ?? 0) > 0) { push = "falhou"; erros.push("push: nenhuma inscrição aceitou"); }
        else push = "sem_destino"; // membro sem inscrição de push
      } catch (err) { push = "falhou"; erros.push(`push: ${String(err).slice(0, 80)}`); }
    }
    if (email === "sem_segredo") erros.push("email: segredo interno ausente");
    if (push === "sem_segredo") erros.push("push: segredo interno ausente");

    const decisao = decidirReserva(email, push, tentativa);
    const patch: Record<string, unknown> = {
      reserva_status: decisao.status,
      reserva_email_status: email,
      reserva_push_status: push,
      reserva_erro: erros.length ? erros.join("; ").slice(0, 300) : null,
    };
    if (decisao.status === "concluida") {
      patch.reserva_em = new Date().toISOString();
      patch.reserva_canais = decisao.canaisAceitos.join(",");
    }
    // Grava o resultado (uma nova tentativa se falhar). Se mesmo assim não gravar, a
    // linha continua 'pendente' com reserva_proxima_em no futuro (trava acima): o
    // próximo envio só acontece depois da espera e respeita o máximo de tentativas.
    let gravou = false;
    for (let i = 0; i < 2 && !gravou; i++) {
      const { error: resErr } = await admin.from("whatsapp_sends").update(patch).eq("id", e.id);
      if (resErr) console.error("[reconciliar] não gravou o resultado da reserva", e.id, resErr.message);
      else gravou = true;
    }
    if (!gravou) { resumo.falhasRegistro++; continue; }

    if (decisao.status === "concluida") { resumo.reservas++; conta(e.paroquia_id).concluidas++; }
    else if (decisao.status === "falhou") { resumo.reservasFalhas++; conta(e.paroquia_id).falhas++; }
    else resumo.reservasPendentes++;
  }

  // ── 2b. Recuperação: última tentativa sem resultado gravado ─────────────────
  // 'pendente' com tentativas = máximo e a espera já vencida: os canais podem ter sido
  // chamados na 5ª tentativa sem que o resultado fosse gravado. Nunca mais seria
  // processada pela consulta acima; classifica como 'incerta' e avisa a coordenação.
  const { data: orfas, error: errOrfa } = await admin
    .from("whatsapp_sends")
    .select(COLUNAS)
    .eq("reserva_status", "pendente")
    .gte("reserva_tentativas", MAX_TENTATIVAS_RESERVA)
    .lte("reserva_proxima_em", new Date(agora).toISOString())
    .order("enviado_em", { ascending: true })
    .limit(MAX_RESERVAS);
  if (errOrfa) console.error("[reconciliar] consulta de reservas órfãs falhou:", errOrfa.message);
  for (const e of (orfas ?? []) as Envio[]) {
    const { data: marcado, error: marcaErr } = await admin
      .from("whatsapp_sends")
      .update({
        reserva_status: "incerta",
        reserva_erro: "resultado da última tentativa não foi gravado: não se sabe se o aviso saiu por e-mail/push",
      })
      .eq("id", e.id)
      .eq("reserva_status", "pendente")
      .eq("reserva_tentativas", e.reserva_tentativas ?? MAX_TENTATIVAS_RESERVA)
      .select("id");
    if (marcaErr) { console.error("[reconciliar] não marcou reserva incerta", e.id, marcaErr.message); resumo.falhasRegistro++; continue; } // tenta de novo na próxima execução
    if (!marcado || marcado.length === 0) continue;
    resumo.reservasIncertas++;
    conta(e.paroquia_id).incertas++;
  }

  // ── 3. Alertas para a coordenação (resultado real; máx. 1 de cada tipo a cada 6 h) ──
  for (const [paroquiaId, { concluidas, falhas, incertas }] of porParoquia) {
    if (concluidas > 0) {
      if (await alertar(admin, paroquiaId, ALERTA_TITULO, agora,
        `${concluidas} aviso(s) não foram entregues pelo WhatsApp e foram reenviados por e-mail ou push. ` +
        "Provável queda da conexão do WhatsApp no serviço de envio: peça ao responsável para reconectar.")) resumo.alertas++;
    }
    if (falhas > 0) {
      if (await alertar(admin, paroquiaId, ALERTA_CRITICO_TITULO, agora,
        `ATENÇÃO: ${falhas} aviso(s) não foram entregues pelo WhatsApp e também NÃO foi possível enviá-los por e-mail ou push ` +
        "(membro sem e-mail/push ou falha nos envios). Esses membros podem não ter sido avisados: confira e avise-os por outro meio.")) resumo.alertas++;
    }
    if (incertas > 0) {
      if (await alertar(admin, paroquiaId, ALERTA_INCERTO_TITULO, agora,
        `${incertas} aviso(s) falharam no WhatsApp e o reenvio por e-mail/push foi tentado, mas o sistema não conseguiu registrar o resultado. ` +
        "Não se sabe se esses membros receberam o aviso (podem ter recebido, até em duplicidade): confira com eles.")) resumo.alertas++;
    }
  }

  return resumo;
}

async function alertar(admin: Admin, paroquiaId: string, titulo: string, agora: number, mensagem: string): Promise<boolean> {
  const { count } = await admin.from("notificacoes").select("id", { count: "exact", head: true })
    .eq("paroquia_id", paroquiaId).eq("titulo", titulo)
    .gte("created_at", new Date(agora - ALERTA_JANELA_MS).toISOString());
  if ((count ?? 0) > 0) return false;
  const { error } = await admin.from("notificacoes").insert({
    paroquia_id: paroquiaId, titulo, mensagem, tipo: "alerta", apenas_coordenacao: true,
  });
  if (error) { console.error("[reconciliar] alerta não gravado:", error.message); return false; }
  return true;
}
