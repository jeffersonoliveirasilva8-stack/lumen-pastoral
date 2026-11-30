// Edge Function — whatsapp-reconciliar
//
// Chamada a cada 2 minutos pelo pg_cron (migration 253). O notificationSrv responde
// 202 quando só GRAVA o pedido; o estado real de cada envio fica em
// GET /notifications/{id}. Esta função:
//   1. consulta o estado real dos envios recentes ainda não confirmados e grava
//      whatsapp_sends.entrega_status;
//   2. quando o WhatsApp falhou, expirou ou ficou parado, reenvia o MESMO aviso por
//      e-mail e push (reserva), uma única vez por envio (reserva_em);
//   3. avisa a coordenação no sino do painel (no máximo 1 alerta a cada 6 horas
//      por paróquia).
// A lógica fica em _shared/whatsapp-reconciliar-core.ts (testada com dependências falsas).
//
// POST /functions/v1/whatsapp-reconciliar
// Headers: Authorization: Bearer <anon_jwt> (gateway) + X-Wa-Secret: <INTERNAL_WA_SECRET>
// Resposta: 200 { ok, verificados, finais, reservas, reservasPendentes, reservasFalhas,
//                 falhasRegistro, alertas, segredos:{email,push} (só presença, nunca o valor) }

// @ts-ignore — tipos Deno injetados pelo runtime
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { reconciliar } from "../_shared/whatsapp-reconciliar-core.ts";

function timingSafeEqual(a: string, b: string): boolean {
  const ae = new TextEncoder().encode(a);
  const be = new TextEncoder().encode(b);
  if (ae.length !== be.length) return false;
  let diff = 0;
  for (let i = 0; i < ae.length; i++) diff |= ae[i] ^ be[i];
  return diff === 0;
}

const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const waSecret = Deno.env.get("INTERNAL_WA_SECRET") ?? "";
  if (!waSecret) return json({ ok: false, error: "INTERNAL_WA_SECRET ausente" }, 503);
  if (!timingSafeEqual(req.headers.get("x-wa-secret") ?? "", waSecret)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "env do Supabase ausente" }, 503);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const resumo = await reconciliar({
    admin,
    fetchFn: fetch,
    supabaseUrl,
    srvUrl: (Deno.env.get("NOTIFICATION_SRV_URL") ?? "").replace(/\/$/, ""),
    srvKey: Deno.env.get("NOTIFICATION_SRV_KEY") ?? "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    agora: Date.now(),
    getSecret: async (env, chave) => {
      const v = Deno.env.get(env);
      if (v && v.trim()) return v;
      try {
        const { data } = await admin.from("_push_config").select("val").eq("key", chave).maybeSingle();
        const s = (data as { val?: unknown } | null)?.val;
        return typeof s === "string" && s.trim() ? s : null;
      } catch { return null; }
    },
  });
  return json({ ok: true, ...resumo });
});
