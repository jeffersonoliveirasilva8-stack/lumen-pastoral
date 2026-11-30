// Núcleo da reconciliação de entrega do WhatsApp (injeção de dependências para
// poder ser testado sem Deno, rede ou banco). Usado por whatsapp-reconciliar/index.ts.
// Testes: bun test supabase/functions/_shared/whatsapp-reconciliar-core.test.ts

import {
  decidirEntrega,
  normalizarEstadoSrv,
  resumoPush,
  textoReserva,
} from "./whatsapp-reconciliacao.ts";

const MAX_VERIFICAR   = 40;       // envios consultados por execução
const MAX_RESERVAS    = 20;       // reservas enviadas por execução
const JANELA_MS       = 24 * 60 * 60 * 1000; // o notificationSrv expira pedidos em 24 h
const ALERTA_TITULO   = "WhatsApp não está entregando avisos";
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
  /** Lê um segredo interno (env ou _push_config). */
  getSecret: (env: string, chave: string) => Promise<string | null>;
};

export type Resumo = { verificados: number; finais: number; reservas: number; alertas: number };

export async function reconciliar(deps: Deps): Promise<Resumo> {
  const { admin, fetchFn, supabaseUrl, srvUrl, srvKey, anonKey, agora } = deps;
  const desde = new Date(agora - JANELA_MS).toISOString();
  const resumo: Resumo = { verificados: 0, finais: 0, reservas: 0, alertas: 0 };
  // ── 1. Estado real dos envios recentes ──────────────────────────────────────
  if (srvUrl && srvKey) {
    const { data: pendentes, error } = await admin
      .from("whatsapp_sends")
      .select("id, membro_id, paroquia_id, evento_tipo, provider_ref, mensagem, enviado_em, entrega_status")
      .eq("status", "sent")
      .not("provider_ref", "is", null)
      .is("reserva_em", null)
      .or("entrega_status.is.null,entrega_status.in.(queued,sending)")
      .gte("enviado_em", desde)
      .order("enviado_em", { ascending: true })
      .limit(MAX_VERIFICAR);
    if (error) console.error("[reconciliar] consulta de pendentes falhou:", error.message);

    for (const e of (pendentes ?? []) as Envio[]) {
      resumo.verificados++;
      const ref = e.provider_ref ?? "";
      if (!UUID_RE.test(ref)) {
        // Envio simulado/sem código real: nada a consultar.
        await admin.from("whatsapp_sends").update({ entrega_status: "sent", entrega_verificada_em: new Date().toISOString() }).eq("id", e.id);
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
      const { error: upErr } = await admin
        .from("whatsapp_sends")
        .update({ entrega_status: d.entrega, entrega_verificada_em: new Date().toISOString() })
        .eq("id", e.id);
      if (upErr) console.error("[reconciliar] update entrega falhou:", upErr.message);
      if (d.final) resumo.finais++;
    }
  } else {
    console.error("[reconciliar] NOTIFICATION_SRV_URL/KEY ausentes: só a reserva será processada.");
  }

  // ── 2. Reserva por e-mail/push dos envios que não foram entregues ───────────
  const { data: semEntrega, error: errRes } = await admin
    .from("whatsapp_sends")
    .select("id, membro_id, paroquia_id, evento_tipo, provider_ref, mensagem, enviado_em, entrega_status")
    .in("entrega_status", ["failed", "expired", "unknown", "parado"])
    .is("reserva_em", null)
    .gte("enviado_em", desde)
    .order("enviado_em", { ascending: true })
    .limit(MAX_RESERVAS);
  if (errRes) console.error("[reconciliar] consulta de reservas falhou:", errRes.message);

  const paroquiasAfetadas = new Map<string, number>();
  if ((semEntrega ?? []).length > 0) {
    const emailSecret = await deps.getSecret("INTERNAL_EMAIL_SECRET", "internal_email_secret");
    const pushSecret  = await deps.getSecret("INTERNAL_PUSH_SECRET", "internal_push_secret");

    for (const e of semEntrega as Envio[]) {
      const { data: m } = await admin.from("membros").select("nome, email, auth_user_id, paroquias(nome)").eq("id", e.membro_id).maybeSingle();
      const canais: string[] = [];
      const texto = textoReserva(e.mensagem);
      const paroquiaNome = ((m?.paroquias as { nome?: string } | null)?.nome ?? "Pastoral") as string;

      if (m?.email && emailSecret) {
        try {
          const r = await fetchFn(`${supabaseUrl}/functions/v1/send-email`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${anonKey}`, apikey: anonKey, "x-email-secret": emailSecret },
            body: JSON.stringify({ template: "aviso_reserva", to: m.email, nome: m.nome ?? "", paroquia: paroquiaNome, mensagem: texto }),
            signal: AbortSignal.timeout(15_000),
          });
          if (r.ok) canais.push("email"); else console.warn("[reconciliar] send-email HTTP", r.status);
        } catch (err) { console.warn("[reconciliar] send-email falhou:", String(err)); }
      }
      if (m?.auth_user_id && pushSecret) {
        try {
          const r = await fetchFn(`${supabaseUrl}/functions/v1/send-push`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${anonKey}`, apikey: anonKey, "x-push-secret": pushSecret },
            body: JSON.stringify({ user_ids: [m.auth_user_id], title: "Aviso do Lumen", body: resumoPush(e.mensagem), url: "/portal-membro" }),
            signal: AbortSignal.timeout(15_000),
          });
          if (r.ok) canais.push("push"); else console.warn("[reconciliar] send-push HTTP", r.status);
        } catch (err) { console.warn("[reconciliar] send-push falhou:", String(err)); }
      }

      // Marca como tratado mesmo sem canal disponível (membro sem e-mail nem push)
      // para não repetir a tentativa a cada 2 minutos.
      await admin.from("whatsapp_sends")
        .update({ reserva_em: new Date().toISOString(), reserva_canais: canais.join(",") || "nenhum" })
        .eq("id", e.id);
      resumo.reservas++;
      paroquiasAfetadas.set(e.paroquia_id, (paroquiasAfetadas.get(e.paroquia_id) ?? 0) + 1);
    }
  }

  // ── 3. Alerta para a coordenação (no máximo 1 a cada 6 h por paróquia) ──────
  for (const [paroquiaId, qtd] of paroquiasAfetadas) {
    const { count } = await admin.from("notificacoes").select("id", { count: "exact", head: true })
      .eq("paroquia_id", paroquiaId).eq("titulo", ALERTA_TITULO)
      .gte("created_at", new Date(agora - ALERTA_JANELA_MS).toISOString());
    if ((count ?? 0) > 0) continue;
    const { error: nErr } = await admin.from("notificacoes").insert({
      paroquia_id: paroquiaId,
      titulo: ALERTA_TITULO,
      mensagem: `${qtd} aviso(s) não foram entregues pelo WhatsApp e foram reenviados por e-mail/push. ` +
        "Provável queda da conexão do WhatsApp no serviço de envio: peça ao responsável para reconectar.",
      tipo: "alerta",
      apenas_coordenacao: true,
    });
    if (nErr) console.error("[reconciliar] alerta não gravado:", nErr.message); else resumo.alertas++;
  }


  return resumo;
}
