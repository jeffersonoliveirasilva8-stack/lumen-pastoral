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
// Legado (CallMeBot, número fixo CALLMEBOT_PHONE):
//   Continua ativo em paralelo como fallback até o fluxo central ser validado
//   em produção. Para desligar: secret COORD_WHATSAPP_CALLMEBOT=off.
//   Eventos só-legado: "substituicao_aprovada", "teste", e chamadas sem ref_id
//   (versões antigas do app em cache).
//
//   "teste_push"  — push de teste para o próprio usuário (sem WhatsApp)

// @ts-ignore
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assertProviderConfigured } from "../_shared/whatsapp-contracts.ts";
import { createProvider } from "../_shared/whatsapp-provider.ts";
import { notificarCoordenacaoWhatsApp, type ResumoCoordenacao } from "../_shared/coord-whatsapp.ts";
import { isEventoCoordenacao, resolverEvento } from "./eventos.ts";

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
    if (evento === "teste_push" && dados.user_id && paroquia_id) {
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
              user_ids: [dados.user_id],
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
    let central: ResumoCentral | null = null;
    if (isEventoCoordenacao(evento) && ref_id) {
      const r = await enviarCentral(evento, ref_id, callerUserId);
      if ("erro" in r) {
        central = { erro: r.erro };
      } else {
        // paróquia confirmada pelo banco — usada também no push abaixo
        paroquia_id = r.paroquiaId;
        // resposta ao navegador sem ids/motivos individuais da coordenação
        central = { destinatarios: r.destinatarios, enviados: r.enviados, pulados: r.pulados, falhas: r.falhas };
      }
    }

    // ── 2. Legado CallMeBot (fallback até validar o fluxo central) ───────────
    const phone  = Deno.env.get("CALLMEBOT_PHONE");
    const apikey = Deno.env.get("CALLMEBOT_APIKEY");
    const callmebotLigado = (Deno.env.get("COORD_WHATSAPP_CALLMEBOT") ?? "on").toLowerCase() !== "off";
    const message = buildMessage(evento, dados);
    let ok = false;
    let callmebot: "enviado" | "falhou" | "desligado" | "nao_configurado";
    if (!callmebotLigado) {
      callmebot = "desligado";
    } else if (!phone || !apikey) {
      callmebot = "nao_configurado";
    } else {
      ok = await sendWhatsApp(phone, apikey, message);
      callmebot = ok ? "enviado" : "falhou";
    }

    const centralOk = !!central && !("erro" in central) && central.falhas === 0;

    if (!central && callmebot === "nao_configurado") {
      return json({ ok: false, error: "CallMeBot not configured" }, 503);
    }

    // Push para coordenação — apenas para eventos sem push via trigger do banco
    // (nova_substituicao e novo_voluntario já têm push na migration 161)
    const EVENTOS_COM_PUSH = ["recusa_escala", "membro_pendente"];
    if (EVENTOS_COM_PUSH.includes(evento) && paroquia_id) {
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
            const pushTitle = evento === "recusa_escala"
              ? `🚫 ${dados.membro ?? "Membro"} recusou a escala`
              : `👥 Novo membro aguardando aprovação`;
            const pushBody = evento === "recusa_escala"
              ? `${dados.escala ?? ""} · ${dados.ministerio ?? ""}`
              : `${dados.nome ?? ""} · ${dados.paroquia ?? ""}`;
            const pushUrl = evento === "recusa_escala" ? "/substituicoes" : "/membros";

            await fetch(`${supabaseUrl}/functions/v1/send-push`, {
              method: "POST",
              headers: {
                "Content-Type":  "application/json",
                "Authorization": `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") ?? ""}`,
                "x-push-secret": pushSecret,
              },
              body: JSON.stringify({ user_ids: userIds, title: pushTitle, body: pushBody, url: pushUrl }),
            });
          }
        }
      } catch {
        // push é fire-and-forget — falha não bloqueia WhatsApp
      }
    }

    return json({ ok: ok || centralOk, evento, central, callmebot });

  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});

// ── Envio pelo fluxo central ─────────────────────────────────────────────────
type ResumoCentral =
  | Omit<ResumoCoordenacao, "resultados">
  | { erro: string };

async function enviarCentral(
  evento: Parameters<typeof resolverEvento>[1],
  refId: string,
  callerUserId: string | null,
): Promise<(ResumoCoordenacao & { paroquiaId: string }) | { erro: string }> {
  try {
    assertProviderConfigured(Deno.env.get);
  } catch (err) {
    console.error("[notificar-whatsapp] Provider central não configurado:", String(err));
    return { erro: "provider_nao_configurado" };
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Membros do usuário que chamou (null = service_role, sem checagem de autoria)
  let callerMembroIds: string[] | null = null;
  if (callerUserId) {
    const { data } = await db
      .from("membros")
      .select("id")
      .eq("auth_user_id", callerUserId)
      .eq("ativo", true);
    callerMembroIds = (data ?? []).map((m: { id: string }) => m.id);
  }

  const appUrl = (Deno.env.get("APP_URL") ?? "https://lumenpastoral.com.br").replace(/\/$/, "");
  const ev = await resolverEvento(db, evento, refId, callerMembroIds, appUrl);
  if ("erro" in ev) {
    console.warn(`[notificar-whatsapp] ${evento} ${refId}: ${ev.erro}`);
    return { erro: ev.erro };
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
    `${resumo.pulados} pulados, ${resumo.falhas} falhas (de ${resumo.destinatarios})`,
  );
  return { ...resumo, paroquiaId: ev.paroquiaId };
}
