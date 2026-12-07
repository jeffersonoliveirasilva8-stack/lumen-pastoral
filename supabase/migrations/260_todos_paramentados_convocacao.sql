-- Migration 260 — "Todos paramentados": convocação de toda a pastoral com resposta
--
-- Pedido da coordenação (07/12/2026): quando uma escala marcada como "Todos
-- paramentados" é publicada, TODOS os membros ativos recebem um aviso e precisam
-- confirmar presença ou recusar com justificativa (portal → Eventos e Formações,
-- que já grava presencas_eventos.presente=false + justificativa na recusa).
--
-- Antes: a tela criava o evento de presença (formacoes_eventos com escala_id) e as
-- linhas de presencas_eventos, mas ninguém era avisado.
--
-- coord_convocar_todos_paramentados(p_escala_id):
--   • só coordenação (admin da paróquia, coordenador, vice);
--   • escala precisa estar publicada e com todos_paramentados = true;
--   • garante o evento de presença da escala (1h antes da celebração) e uma linha
--     em presencas_eventos para cada membro ativo;
--   • avisa cada membro: notificação no portal + WhatsApp (aviso_pastoral, só com
--     opt-in e telefone; melhor esforço, idempotente por membro+evento);
--   • idempotente: escalas.paramentados_convocados_em registra o disparo; chamar de
--     novo não reenvia (devolve ja_convocado = true).
--
-- Idempotente. Não altera dados existentes além da coluna nova.

ALTER TABLE public.escalas
  ADD COLUMN IF NOT EXISTS paramentados_convocados_em TIMESTAMPTZ;

COMMENT ON COLUMN public.escalas.paramentados_convocados_em IS
  'Quando a convocação "Todos paramentados" foi disparada a toda a pastoral (migration 260).';

CREATE OR REPLACE FUNCTION public.coord_convocar_todos_paramentados(p_escala_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_id   UUID := auth.uid();
  v_caller    UUID;
  v_e         public.escalas%ROWTYPE;
  v_evento_id UUID;
  v_inicio    TIMESTAMP;
  v_paroquia  TEXT;
  v_quando    TEXT;
  v_msg       TEXT;
  v_total     INT := 0;
  v_whats     INT := 0;
  r           RECORD;
BEGIN
  IF v_auth_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  SELECT * INTO v_e FROM public.escalas WHERE id = p_escala_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'escala_nao_encontrada');
  END IF;

  v_caller := public._portal_membro_id();
  IF NOT (
    public._portal_is_admin(v_e.paroquia_id)
    OR public._portal_is_coord(v_caller)
    OR EXISTS (SELECT 1 FROM public.membros
               WHERE id = v_caller AND paroquia_id = v_e.paroquia_id AND ativo = true
                 AND tipo_acesso IN ('vice', 'coordenador'))
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  IF NOT COALESCE(v_e.todos_paramentados, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'escala_sem_todos_paramentados');
  END IF;
  IF v_e.status <> 'publicada' THEN
    RETURN jsonb_build_object('success', false, 'error', 'escala_nao_publicada', 'status', v_e.status);
  END IF;
  IF v_e.paramentados_convocados_em IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'ja_convocado', true,
                              'convocado_em', v_e.paramentados_convocados_em);
  END IF;

  -- Evento de presença da escala (o mesmo que a tela criava ao publicar).
  SELECT id INTO v_evento_id FROM public.formacoes_eventos WHERE escala_id = v_e.id LIMIT 1;
  v_inicio := (v_e.data + COALESCE(v_e.hora_inicio, '01:00'::time)) - interval '1 hour';
  IF v_evento_id IS NULL THEN
    INSERT INTO public.formacoes_eventos
      (paroquia_id, titulo, tipo, data_inicio, observacoes, criado_por, escala_id, obrigatorio)
    VALUES
      (v_e.paroquia_id, v_e.titulo, 'formacao', v_inicio,
       'Todos paramentados — confirme presença ou recuse com justificativa.',
       v_auth_id, v_e.id, true)
    RETURNING id INTO v_evento_id;
  END IF;

  INSERT INTO public.presencas_eventos (evento_id, membro_id, presente, confirmado_pelo_membro)
  SELECT v_evento_id, m.id, NULL, false
  FROM public.membros m
  WHERE m.paroquia_id = v_e.paroquia_id AND m.ativo = true
    AND NOT EXISTS (SELECT 1 FROM public.presencas_eventos pe
                    WHERE pe.evento_id = v_evento_id AND pe.membro_id = m.id);

  SELECT count(*) INTO v_total
  FROM public.presencas_eventos pe
  JOIN public.membros m ON m.id = pe.membro_id AND m.ativo = true
  WHERE pe.evento_id = v_evento_id;

  SELECT nome INTO v_paroquia FROM public.paroquias WHERE id = v_e.paroquia_id;
  v_quando := to_char(v_e.data, 'DD/MM/YYYY')
           || CASE WHEN v_e.hora_inicio IS NOT NULL THEN ' às ' || left(v_e.hora_inicio::text, 5) ELSE '' END;
  v_msg := 'Toda a pastoral está convocada, paramentada, para ' || v_e.titulo || ' em ' || v_quando || '. '
        || 'Confirme sua presença no portal (Eventos e Formações). Se não puder ir, recuse informando a justificativa.';

  -- Notificação no portal para cada membro ativo.
  INSERT INTO public.notificacoes
    (paroquia_id, titulo, mensagem, tipo, lida, apenas_admin, apenas_coordenacao,
     destinatario_id, link_referencia)
  SELECT v_e.paroquia_id, '👘 Todos paramentados: ' || v_e.titulo, v_msg, 'aviso', false, false, false,
         pe.membro_id, '/portal-membro/eventos'
  FROM public.presencas_eventos pe
  JOIN public.membros m ON m.id = pe.membro_id AND m.ativo = true
  WHERE pe.evento_id = v_evento_id;

  -- WhatsApp (só com consentimento e telefone). Melhor esforço: nunca falha a convocação.
  BEGIN
    FOR r IN
      SELECT m.id AS membro_id, m.nome
      FROM public.presencas_eventos pe
      JOIN public.membros m ON m.id = pe.membro_id
      WHERE pe.evento_id = v_evento_id AND m.ativo = true
        AND m.whatsapp_opt_in = true
        AND NULLIF(btrim(COALESCE(m.whatsapp_telefone, '')), '') IS NOT NULL
    LOOP
      BEGIN
        PERFORM public._outbox_insert_safe(
          p_evento_id     := public._outbox_evento_id(r.membro_id, 'aviso_pastoral', v_evento_id),
          p_evento_ref_id := v_evento_id,
          p_evento_tipo   := 'aviso_pastoral',
          p_membro_id     := r.membro_id,
          p_paroquia_id   := v_e.paroquia_id,
          p_payload       := jsonb_build_object('context', jsonb_build_object(
            'nome_membro',   COALESCE(NULLIF(split_part(r.nome, ' ', 1), ''), 'Prezado(a)'),
            'paroquia_nome', COALESCE(v_paroquia, ''),
            'mensagem',      v_msg
          ))
        );
        v_whats := v_whats + 1;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'coord_convocar_todos_paramentados: WhatsApp falhou membro %: %', r.membro_id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'coord_convocar_todos_paramentados: WhatsApp falhou: %', SQLERRM;
  END;

  UPDATE public.escalas SET paramentados_convocados_em = now() WHERE id = v_e.id;

  RETURN jsonb_build_object(
    'success',    true,
    'evento_id',  v_evento_id,
    'convocados', v_total,
    'whatsapp',   v_whats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.coord_convocar_todos_paramentados(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coord_convocar_todos_paramentados(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
