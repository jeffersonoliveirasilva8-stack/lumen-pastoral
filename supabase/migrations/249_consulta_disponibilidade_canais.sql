-- Migration 249 — Consulta de disponibilidade: avisos por push, e-mail e WhatsApp
--
-- Além da notificação no portal (migration 246), a publicação da consulta passa
-- a avisar cada destinatário por:
--   • Push (web push, send-push) — para quem tem conta no portal;
--   • E-mail (send-email, template 'consulta_disponibilidade') — para quem tem e-mail;
--   • WhatsApp (whatsapp_outbox, evento 'aviso_pastoral') — SÓ para membros com
--     whatsapp_opt_in = true e telefone cadastrado (consentimento respeitado).
--
-- Tudo em melhor esforço: cada canal está em seu próprio bloco com EXCEPTION, então
-- uma falha (secret ausente, pg_net, outbox) só gera WARNING e NUNCA impede a
-- publicação nem a notificação no portal. O WhatsApp é idempotente por
-- (membro, consulta). Reaproveita a mesma infraestrutura e secrets dos avisos de
-- escala (_push_config: internal_push_secret / internal_email_secret).
--
-- REQUER o deploy da Edge Function send-email (novo template). Sem o deploy, o
-- e-mail volta 400 "Unknown template" e os demais canais continuam funcionando.
-- Idempotente. Depende da 246 e da 248.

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
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_push_secret),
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
            headers := jsonb_build_object('Content-Type', 'application/json', 'x-email-secret', v_email_secret),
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

CREATE OR REPLACE FUNCTION public.coord_publicar_consulta(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c       public.consultas_disponibilidade%ROWTYPE;
  v_funcoes UUID[];
  v_total   INT;
  v_hoje    DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
  IF NOT public._consulta_gestor(v_c.paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  IF v_c.status <> 'rascunho' THEN
    RAISE EXCEPTION 'Esta consulta já foi publicada';
  END IF;
  IF v_c.prazo_resposta <= now() THEN
    RAISE EXCEPTION 'O prazo de resposta já passou. Ajuste o prazo antes de publicar';
  END IF;
  IF NOT v_c.recorrente AND NOT EXISTS (SELECT 1 FROM public.consulta_disponibilidade_datas
                  WHERE consulta_id = v_c.id AND data >= v_hoje) THEN
    RAISE EXCEPTION 'Todas as datas da consulta já passaram';
  END IF;

  SELECT array_agg(ministerio_id) INTO v_funcoes
  FROM public.consulta_disponibilidade_funcoes WHERE consulta_id = v_c.id;
  IF v_funcoes IS NULL THEN RAISE EXCEPTION 'A consulta não tem funções'; END IF;

  INSERT INTO public.consulta_disponibilidade_destinatarios (consulta_id, membro_id, ministerio_ids)
  SELECT v_c.id, r.membro_id, r.ministerio_ids
  FROM public._consulta_resolver_destinatarios(
         v_c.paroquia_id, v_funcoes, v_c.publico,
         v_c.filtro_ministerio_ids, v_c.filtro_atuacao_ids) r
  ON CONFLICT (consulta_id, membro_id) DO NOTHING;
  GET DIAGNOSTICS v_total = ROW_COUNT;

  IF v_total = 0 THEN
    RAISE EXCEPTION 'Nenhum membro elegível recebe esta consulta com os filtros escolhidos';
  END IF;

  INSERT INTO public.notificacoes
    (paroquia_id, titulo, mensagem, tipo, destinatario_id, criada_por, link_referencia)
  SELECT v_c.paroquia_id,
         'Consulta de disponibilidade: ' || v_c.titulo,
         'Você consegue servir? Responda até '
           || to_char(v_c.prazo_resposta AT TIME ZONE 'America/Sao_Paulo', 'DD/MM "às" HH24:MI') || '.',
         'aviso', d.membro_id, auth.uid(), '/portal-membro/disponibilidade'
  FROM public.consulta_disponibilidade_destinatarios d
  WHERE d.consulta_id = v_c.id;

  UPDATE public.consulta_disponibilidade_destinatarios
     SET notificado_em = now() WHERE consulta_id = v_c.id;

  UPDATE public.consultas_disponibilidade
     SET status = 'aberta', publicada_em = now(), updated_at = now()
   WHERE id = v_c.id;

  -- Canais extras (push, e-mail, WhatsApp), em melhor esforço: nunca falham a publicação.
  PERFORM public._consulta_notificar_canais(v_c.id);

  RETURN jsonb_build_object('ok', true, 'id', v_c.id, 'destinatarios', v_total);
END;
$$;
