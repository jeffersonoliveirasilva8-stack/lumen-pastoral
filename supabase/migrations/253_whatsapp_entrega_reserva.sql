-- Migration 253 — WhatsApp: estado real da entrega + reserva por e-mail/push + alerta
--
-- Problema: o Lumen marcava o envio como 'sent' assim que o notificationSrv
-- respondia 202 ("pedido gravado"). Se a sessão do WhatsApp cai, o serviço marca o
-- pedido como 'failed' internamente e o Lumen nunca ficava sabendo (queda
-- despercebida desde 19/11/2026).
--
-- Solução (edge function whatsapp-reconciliar, a cada 2 minutos):
--   1. consulta GET /notifications/{id} no notificationSrv e grava entrega_status;
--   2. se falhou, expirou ou ficou parado, envia o MESMO aviso por e-mail e push
--      (reserva) uma única vez (reserva_em);
--   3. avisa a coordenação (sino do painel) quando há falhas de entrega.
--
-- Não altera consentimento, deduplicação, outbox nem o worker. Idempotente.

ALTER TABLE public.whatsapp_sends
  ADD COLUMN IF NOT EXISTS provider_ref          TEXT,
  ADD COLUMN IF NOT EXISTS mensagem              TEXT,
  ADD COLUMN IF NOT EXISTS entrega_status        TEXT,
  ADD COLUMN IF NOT EXISTS entrega_verificada_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reserva_em            TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reserva_canais        TEXT;

DO $$ BEGIN
  ALTER TABLE public.whatsapp_sends
    ADD CONSTRAINT whatsapp_sends_entrega_status_check
    CHECK (entrega_status IS NULL OR entrega_status IN
      ('queued', 'sending', 'sent', 'failed', 'expired', 'unknown', 'parado'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN public.whatsapp_sends.provider_ref IS
  'UUID da notificação no notificationSrv (usado para consultar o estado real).';
COMMENT ON COLUMN public.whatsapp_sends.mensagem IS
  'Texto enviado, guardado para a reserva por e-mail/push. Mesmo conteúdo já enviado ao notificationSrv.';
COMMENT ON COLUMN public.whatsapp_sends.entrega_status IS
  'Estado real no notificationSrv: queued/sending/sent/failed/expired/unknown; parado = ficou queued/sending além do limite. NULL = ainda não verificado.';
COMMENT ON COLUMN public.whatsapp_sends.reserva_em IS
  'Quando o aviso foi reenviado por e-mail/push porque o WhatsApp não entregou.';

-- Envios antigos aceitos pelo serviço: o código devolvido ficou em resposta_body.
UPDATE public.whatsapp_sends
   SET provider_ref = resposta_body
 WHERE provider_ref IS NULL
   AND status = 'sent'
   AND resposta_body ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

-- Fila de verificação do reconciliador.
CREATE INDEX IF NOT EXISTS whatsapp_sends_verificar_idx
  ON public.whatsapp_sends (enviado_em)
  WHERE status = 'sent' AND provider_ref IS NOT NULL
    AND reserva_em IS NULL AND (entrega_status IS NULL OR entrega_status IN ('queued', 'sending'));

-- Reconciliador a cada 2 minutos (mesmo padrão dos demais jobs: URL e chave anon
-- vêm de _edge_fn_url()/_cfg_anon_key(); o segredo interno autentica a chamada).
SELECT cron.schedule(
  'whatsapp-reconciliar',
  '*/2 * * * *',
  $cron$
  SELECT net.http_post(
    url     := public._edge_fn_url('whatsapp-reconciliar'),
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || public._cfg_anon_key(),
      'X-Wa-Secret',   COALESCE((SELECT val FROM public._push_config WHERE key = 'internal_wa_secret'), '')
    ),
    body    := '{}'::jsonb
  );
  $cron$
);

NOTIFY pgrst, 'reload schema';
