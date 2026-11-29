-- Migration 252 — Corrige 401 no push e e-mail da consulta de disponibilidade
--
-- A 249 chamava send-push/send-email só com x-push-secret/x-email-secret. O
-- gateway das Edge Functions exige também o header Authorization (chave anon,
-- pública), como já fazem os demais disparos (migrations 159/161). Sem ele,
-- a resposta era 401 "Missing authorization header" e nada era enviado.
-- Só muda os headers; o restante da função é idêntico à 249. Idempotente.

CREATE OR REPLACE FUNCTION public._consulta_notificar_canais(p_consulta_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c            public.consultas_disponibilidade%ROWTYPE;
  v_paroquia     TEXT;
  v_prazo_txt    TEXT;
  v_push_secret  TEXT;
  v_email_secret TEXT;
  v_user_ids     UUID[];
  v_msg          TEXT;
  r              RECORD;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT nome INTO v_paroquia FROM public.paroquias WHERE id = v_c.paroquia_id;
  v_prazo_txt := to_char(v_c.prazo_resposta AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI');
  v_msg := 'Nova consulta de disponibilidade: "' || v_c.titulo || '". '
        || 'Responda até ' || v_prazo_txt || ' no portal do Lumen, no menu Consultas. '
        || 'Sua resposta vale só para esta consulta.';

  -- ── Push ──
  BEGIN
    SELECT array_agg(m.auth_user_id) INTO v_user_ids
    FROM public.consulta_disponibilidade_destinatarios d
    JOIN public.membros m ON m.id = d.membro_id
    WHERE d.consulta_id = p_consulta_id AND m.auth_user_id IS NOT NULL;
    SELECT val INTO v_push_secret FROM public._push_config WHERE key = 'internal_push_secret';
    IF v_user_ids IS NOT NULL AND v_push_secret IS NOT NULL THEN
      PERFORM net.http_post(
        url     := 'https://cusuoggmlhtvrclrzvfr.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN1c3VvZ2dtbGh0dnJjbHJ6dmZyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNzk1OTUsImV4cCI6MjA5NDg1NTU5NX0.14p2eZ2SLHYLlJ5mWsOyxAR_cGNbxHSZ9E9kmEbuI5I', 'x-push-secret', v_push_secret),
        body    := jsonb_build_object(
          'user_ids', to_jsonb(v_user_ids),
          'title',    'Consulta de disponibilidade',
          'body',     v_c.titulo || ' — responda até ' || v_prazo_txt,
          'url',      '/portal-membro/disponibilidade'
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '_consulta_notificar_canais: push falhou: %', SQLERRM;
  END;

  -- ── E-mail ──
  BEGIN
    SELECT val INTO v_email_secret FROM public._push_config WHERE key = 'internal_email_secret';
    IF v_email_secret IS NOT NULL THEN
      FOR r IN
        SELECT m.id AS membro_id, m.nome,
               (SELECT u.email FROM auth.users u WHERE u.id = m.auth_user_id LIMIT 1) AS email
        FROM public.consulta_disponibilidade_destinatarios d
        JOIN public.membros m ON m.id = d.membro_id
        WHERE d.consulta_id = p_consulta_id
      LOOP
        CONTINUE WHEN r.email IS NULL;
        BEGIN
          PERFORM net.http_post(
            url     := 'https://cusuoggmlhtvrclrzvfr.supabase.co/functions/v1/send-email',
            headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN1c3VvZ2dtbGh0dnJjbHJ6dmZyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNzk1OTUsImV4cCI6MjA5NDg1NTU5NX0.14p2eZ2SLHYLlJ5mWsOyxAR_cGNbxHSZ9E9kmEbuI5I', 'x-email-secret', v_email_secret),
            body    := jsonb_build_object(
              'template',     'consulta_disponibilidade',
              'to',           r.email,
              'nome',         r.nome,
              'paroquia',     COALESCE(v_paroquia, ''),
              'escalaTitulo', v_c.titulo,
              'escalaData',   v_prazo_txt
            )
          );
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING '_consulta_notificar_canais: e-mail falhou membro %: %', r.membro_id, SQLERRM;
        END;
      END LOOP;
    ELSE
      RAISE WARNING '_consulta_notificar_canais: e-mail não enviado — internal_email_secret não configurado';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '_consulta_notificar_canais: e-mail falhou: %', SQLERRM;
  END;

  -- ── WhatsApp (só com consentimento e telefone) ──
  BEGIN
    FOR r IN
      SELECT m.id AS membro_id, m.nome
      FROM public.consulta_disponibilidade_destinatarios d
      JOIN public.membros m ON m.id = d.membro_id
      WHERE d.consulta_id = p_consulta_id
        AND m.whatsapp_opt_in = true
        AND NULLIF(btrim(COALESCE(m.whatsapp_telefone, '')), '') IS NOT NULL
    LOOP
      BEGIN
        PERFORM public._outbox_insert_safe(
          p_evento_id     := public._outbox_evento_id(r.membro_id, 'aviso_pastoral', p_consulta_id),
          p_evento_ref_id := p_consulta_id,
          p_evento_tipo   := 'aviso_pastoral',
          p_membro_id     := r.membro_id,
          p_paroquia_id   := v_c.paroquia_id,
          p_payload       := jsonb_build_object('context', jsonb_build_object(
            'nome_membro',   COALESCE(NULLIF(split_part(r.nome, ' ', 1), ''), 'Prezado(a)'),
            'paroquia_nome', COALESCE(v_paroquia, ''),
            'mensagem',      v_msg
          ))
        );
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING '_consulta_notificar_canais: WhatsApp falhou membro %: %', r.membro_id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '_consulta_notificar_canais: WhatsApp falhou: %', SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public._consulta_notificar_canais(UUID) FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
