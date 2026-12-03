// Edge Function — notificar-whatsapp
// Avisos de WhatsApp (e push) para a COORDENAÇÃO em eventos críticos.
//
// POST /functions/v1/notificar-whatsapp
// Body: { evento: string, ref_id?: uuid, paroquia_id?: uuid, dados?: Record<string,string> }
//
// Eventos de coordenação (fluxo central, com ref_id):
//   "nova_substituicao"  ref_id = substituicoes.id   — membro abriu pedido
//   "novo_voluntario"    ref_id = substituicoes.id   — membro se voluntariou
//   "membro_pendente"    ref_id = membros.id         — novo membro aguardando aprovação
//   "recusa_escala"      ref_id = substituicoes.id   — membro recusou escala (solenidade)
//
//   Com ref_id, cada coordenador/vice/administrador da paróquia com WhatsApp e
//   consentimento ativos recebe a mensagem individualmente pelo MESMO fluxo de
//   send-whatsapp: _pode_enviar_whatsapp → whatsapp_sends → NotificationSrvProvider
//   (ver _shared/coord-whatsapp.ts). O conteúdo vem do banco, não de `dados`.
//
// Backup permanente (CallMeBot, número fixo CALLMEBOT_PHONE) — decisão do Jeff, 03/12/2026:
//   dispara só se o central não cobriu a coordenação (erro de banco/provider,
//   nenhum destinatário, falha total ou parcial) e nunca para um número que já
//   recebeu pelo central. Ver decidirFallbackCallMeBot em _shared/coord-whatsapp.ts.
//   Fica ativo por padrão; COORD_WHATSAPP_CALLMEBOT=off só em emergência.
//   Eventos só-legado: "substituicao_aprovada", "teste", e chamadas sem ref_id
//   (versões antigas do app em cache).
//
//   "teste_push"  — push de teste para o próprio usuário (sem WhatsApp)

// @ts-ignore
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assertProviderConfigured, renderMensagem, type TemplateContext } from "../_shared/whatsapp-contracts.ts";
import { createProvider } from "../_shared/whatsapp-provider.ts";
import {
  decidirFallbackCallMeBot,
  type EstadoCentral,
  notificarCoordenacaoWhatsApp,
} from "../_shared/coord-whatsapp.ts";
import { isEventoCoordenacao, montarPushCoordenacao, resolverEvento } from "./eventos.ts";

const CORS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function sendWhatsApp(phone: string, apikey: string, text: string): Promise<boolean> {
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(apikey)}`;
  try {
    const res = await fetch(url, { method: "GET" });
    return res.ok;
  } catch {
    return false;
  }
}

function buildMessage(evento: string, dados: Record<string, string>): string {
  const hora = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

  switch (evento) {
    case "novo_voluntario":
      return (
        `🙋 *Voluntário na substituição*\n` +
        `📋 Escala: ${dados.escala ?? "—"}\n` +
        `⛪ Função: ${dados.ministerio ?? "—"}\n` +
        `👤 Solicitante: ${dados.solicitante ?? "—"}\n` +
        `✅ Voluntário: ${dados.voluntario ?? "—"}\n` +
        `🕐 ${hora} — Aguardando sua aprovação no painel.`
      );

    case "nova_substituicao":
      return (
        `🔄 *Nova substituição solicitada*\n` +
        `📋 Escala: ${dados.escala ?? "—"}\n` +
        `⛪ Função: ${dados.ministerio ?? "—"}\n` +
        `👤 Membro: ${dados.solicitante ?? "—"}\n` +
        `💬 Motivo: ${dados.motivo ?? "Não informado"}\n` +
        `🕐 ${hora} — Acesse o painel para gerenciar.`
      );

    case "membro_pendente":
      return (
        `👥 *Novo membro aguardando aprovação*\n` +
        `👤 Nome: ${dados.nome ?? "—"}\n` +
        `📧 E-mail: ${dados.email ?? "—"}\n` +
        `⛪ Paróquia: ${dados.paroquia ?? "—"}\n` +
        `🕐 ${hora} — Acesse Membros para aprovar.`
      );

    case "substituicao_aprovada":
      return (
        `✅ *Substituição aprovada*\n` +
        `📋 Escala: ${dados.escala ?? "—"}\n` +
        `👤 ${dados.solicitante ?? "—"} substituído por ${dados.substituto ?? "—"}\n` +
        `🕐 ${hora}`
      );

    case "recusa_escala":
      return (
        `🚫 *Membro recusou a escala*\n` +
        `📋 Escala: ${dados.escala ?? "—"}\n` +
        `⛪ Função: ${dados.ministerio ?? "—"}\n` +
        `👤 Membro: ${dados.membro ?? "—"}\n` +
        `💬 Motivo: ${dados.motivo ?? "Não informado"}\n` +
        `🕐 ${hora} — Acesse o painel para gerenciar a substituição.`
      );

    case "teste":
      return `✅ *Lumen Pastoral*\nNotificações WhatsApp ativadas com sucesso! 🎉\n🕐 ${hora}`;

    default:
      return `📢 *Lumen Pastoral* — ${evento}\n🕐 ${hora}`;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  const json = (d: unknown, s = 200) =>
    new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

  try {
    // Aceita chamadas autenticadas (JWT) OU internas (service role via pg_net)
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader) return json({ ok: false, error: "Unauthorized" }, 401);

    // Valida JWT se não for service role
    const isServiceRole = authHeader.includes(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "NONE");
    let callerUserId: string | null = null;
    if (!isServiceRole) {
      const admin = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      const token = authHeader.replace("Bearer ", "");
      const { data: { user }, error } = await admin.auth.getUser(token);
      if (error || !user) return json({ ok: false, error: "Unauthorized" }, 401);
      callerUserId = user.id;
    }

    const body = await req.json() as {
      evento: string; dados?: Record<string, string>; paroquia_id?: string; ref_id?: string;
    };
    const { evento, dados = {}, ref_id } = body;
    let paroquia_id = body.paroquia_id;
    if (!evento) return json({ ok: false, error: "Missing field: evento" }, 400);

    // Evento especial: push de teste para um usuário específico (sem WhatsApp)
    // Push de teste só para o PRÓPRIO usuário logado (dados.user_id só vale
    // em chamada interna com service_role).
    const alvoTeste = callerUserId ?? (isServiceRole ? dados.user_id : undefined);
    if (evento === "teste_push" && alvoTeste && paroquia_id) {
      try {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
        const { data: cfg } = await admin.from("_push_config").select("val").eq("key", "internal_push_secret").single();
        if (cfg?.val) {
          fetch(`${supabaseUrl}/functions/v1/send-push`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") ?? ""}`,
              "x-push-secret": cfg.val,
            },
            body: JSON.stringify({
              user_ids: [alvoTeste],
              title: "🔔 Notificações ativas!",
              body: "Lumen Pastoral está enviando alertas para este dispositivo.",
              url: "/painel",
            }),
          }).catch(() => {});
        }
      } catch { /* fire-and-forget */ }
      return json({ ok: true, evento });
    }

    // ── 1. Fluxo central: WhatsApp individual para cada pessoa da coordenação ──
    let estado: EstadoCentral = { tipo: "nao_usado" };
    let central: ResumoCentral | null = null;
    let mensagemFallback: string | null = null;
    let contextoBanco: Record<string, unknown> | null = null;
    if (isEventoCoordenacao(evento) && ref_id) {
      const r = await enviarCentral(evento, ref_id, callerUserId);
      estado = r.estado;
      central = r.publico;
      mensagemFallback = r.mensagemFallback;
      contextoBanco = r.contexto;
      // paróquia confirmada pelo banco — usada também no push abaixo
      if (r.paroquiaId) paroquia_id = r.paroquiaId;
    }

    // ── 2. Backup CallMeBot (permanente, só quando o central não entrega) ────
    //    Só dispara quando o central não cobriu a coordenação, e nunca para um
    //    número que já recebeu pelo central (ver decidirFallbackCallMeBot).
    const phone  = Deno.env.get("CALLMEBOT_PHONE");
    const apikey = Deno.env.get("CALLMEBOT_APIKEY");
    const callmebotLigado = (Deno.env.get("COORD_WHATSAPP_CALLMEBOT") ?? "on").toLowerCase() !== "off";
    const decisao = decidirFallbackCallMeBot(estado, phone);
    let ok = false;
    let callmebot: string;
    if (!decisao.enviar) {
      callmebot = decisao.motivo;
    } else if (!callmebotLigado) {
      callmebot = "desligado";
    } else if (!phone || !apikey) {
      callmebot = "nao_configurado";
    } else {
      // Quando o evento foi resolvido pelo banco, o fallback usa o texto do banco;
      // só o caminho legado (sem ref_id / erro de banco) usa `dados` do cliente.
      ok = await sendWhatsApp(phone, apikey, mensagemFallback ?? buildMessage(evento, dados));
      callmebot = ok ? "enviado" : "falhou";
    }

    const centralOk = !!central && !("erro" in central) && central.falhas === 0 && central.destinatarios > 0;

    if (estado.tipo === "nao_usado" && callmebot === "nao_configurado") {
      return json({ ok: false, error: "CallMeBot not configured" }, 503);
    }

    // Push para coordenação — apenas para eventos sem push via trigger do banco
    // (nova_substituicao e novo_voluntario já têm push na migration 161)
    // Texto e paróquia vêm do BANCO (evento resolvido por ref_id). Sem evento
    // resolvido — chamada sem ref_id, recusada ou com erro de banco — não há
    // push: o texto enviado pelo navegador nunca chega à coordenação.
    const push = contextoBanco && isEventoCoordenacao(evento)
      ? montarPushCoordenacao(evento, contextoBanco)
      : null;
    if (push && paroquia_id) {
      try {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const admin = createClient(supabaseUrl, serviceKey);

        // Busca auth_user_id de todos os coordenadores/admins da paróquia
        const { data: coords } = await admin
          .from("membros")
          .select("auth_user_id")
          .eq("paroquia_id", paroquia_id)
          .in("tipo_acesso", ["coordenador", "administrador", "vice"])
          .eq("ativo", true)
          .not("auth_user_id", "is", null);

        const userIds = (coords ?? [])
          .map((c: { auth_user_id: string }) => c.auth_user_id)
          .filter(Boolean);

        if (userIds.length > 0) {
          const { data: cfg } = await admin
            .from("_push_config")
            .select("val")
            .eq("key", "internal_push_secret")
            .single();

          const pushSecret = cfg?.val;
          if (pushSecret) {
            await fetch(`${supabaseUrl}/functions/v1/send-push`, {
              method: "POST",
              headers: {
                "Content-Type":  "application/json",
                "Authorization": `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") ?? ""}`,
                "x-push-secret": pushSecret,
              },
              body: JSON.stringify({ user_ids: userIds, title: push.title, body: push.body, url: push.url }),
            });
          }
        }
      } catch {
        // push é fire-and-forget — falha não bloqueia WhatsApp
      }
    }

    // Detalhes ficam só no log do servidor; o navegador recebe apenas ok/evento
    // (nenhum total, id ou motivo sobre a coordenação).
    console.log(`[notificar-whatsapp] ${evento}: central=${JSON.stringify(central)} callmebot=${callmebot} fallback=${decisao.motivo}`);
    return json({ ok: ok || centralOk, evento });

  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});

// ── Envio pelo fluxo central ─────────────────────────────────────────────────
type ResumoCentral =
  | { destinatarios: number; enviados: number; pulados: number; falhas: number }
  | { erro: string };

type ResultadoCentral = {
  estado: EstadoCentral;
  /** Resumo devolvido ao navegador — sem ids, telefones ou motivos individuais. */
  publico: ResumoCentral;
  paroquiaId: string | null;
  /** Contexto lido do banco (null se o evento não foi resolvido). */
  contexto: Record<string, unknown> | null;
  /** Texto do banco para o fallback CallMeBot (null se o evento não foi resolvido). */
  mensagemFallback: string | null;
};

async function enviarCentral(
  evento: Parameters<typeof resolverEvento>[1],
  refId: string,
  callerUserId: string | null,
): Promise<ResultadoCentral> {
  const falhaInfra = (erro: string): ResultadoCentral =>
    ({ estado: { tipo: "erro_infra" }, publico: { erro }, paroquiaId: null, contexto: null, mensagemFallback: null });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Membros do usuário que chamou (null = service_role, sem checagem de autoria)
  let callerMembroIds: string[] | null = null;
  if (callerUserId) {
    const { data, error } = await db
      .from("membros")
      .select("id")
      .eq("auth_user_id", callerUserId)
      .eq("ativo", true);
    if (error) {
      console.error("[notificar-whatsapp] Erro ao identificar o chamador:", error.message);
      return falhaInfra("erro_consulta");
    }
    callerMembroIds = (data ?? []).map((m: { id: string }) => m.id);
  }

  const appUrl = (Deno.env.get("APP_URL") ?? "https://lumenpastoral.com.br").replace(/\/$/, "");
  const ev = await resolverEvento(db, evento, refId, callerMembroIds, appUrl);
  if ("erro" in ev) {
    console.warn(`[notificar-whatsapp] ${evento} ${refId}: ${ev.erro}${ev.detalhe ? ` (${ev.detalhe})` : ""}`);
    if (ev.status >= 500) return falhaInfra(ev.erro);
    return { estado: { tipo: "recusado" }, publico: { erro: ev.erro }, paroquiaId: null, contexto: null, mensagemFallback: null };
  }

  let mensagemFallback: string | null = null;
  try {
    mensagemFallback = renderMensagem(ev.eventoTipo, {
      ...ev.contexto, nome_coordenador: "Coordenação",
    } as unknown as TemplateContext);
  } catch { /* fallback usa o texto legado */ }

  try {
    assertProviderConfigured(Deno.env.get);
  } catch (err) {
    console.error("[notificar-whatsapp] Provider central não configurado:", String(err));
    return { ...falhaInfra("provider_nao_configurado"), paroquiaId: ev.paroquiaId, contexto: ev.contexto, mensagemFallback };
  }

  const resumo = await notificarCoordenacaoWhatsApp(db, createProvider(), {
    paroquiaId:       ev.paroquiaId,
    eventoTipo:       ev.eventoTipo,
    eventoRefId:      ev.eventoRefId,
    contexto:         ev.contexto,
    excluirMembroIds: [ev.autorMembroId],
  });
  console.log(
    `[notificar-whatsapp] ${evento} → coordenação: ${resumo.enviados} enviados, ` +
    `${resumo.pulados} pulados, ${resumo.falhas} falhas (de ${resumo.destinatarios})` +
    (resumo.erro ? ` — ${resumo.erro}` : ""),
  );
  return {
    estado: { tipo: "executado", resumo },
    publico: resumo.erro
      ? { erro: resumo.erro }
      : { destinatarios: resumo.destinatarios, enviados: resumo.enviados, pulados: resumo.pulados, falhas: resumo.falhas },
    paroquiaId: ev.paroquiaId,
    contexto: ev.contexto,
    mensagemFallback,
  };
}
