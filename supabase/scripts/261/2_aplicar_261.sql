DO $do$
BEGIN
  SET LOCAL statement_timeout = '60s';
  IF to_regprocedure('public._formacao_pode_gerir(uuid)') IS NULL THEN
    RAISE EXCEPTION 'ABORTADO_SEM_ALTERAR: migration 259 não está aplicada';
  END IF;
  EXECUTE $mig$-- Migration 261 — Formações: membro justifica a falta depois da formação
--
-- Pedido do Jeff (07/12/2026): quando a coordenação marca falta, o membro pode
-- escrever a justificativa pelo portal, mesmo com a lista já confirmada. Ele não
-- consegue mudar a falta, só o texto da justificativa. Parte da 259.
--
--   * RPC portal_justificar_falta_formacao(p_evento_id, p_justificativa):
--     só o próprio membro, só se estiver marcado como falta (presente=false),
--     só depois do início do evento, texto de 3 a 300 caracteres.
--   * O trigger da lista confirmada (259) passa a deixar essa RPC alterar
--     apenas a justificativa (flag de transação lumen.justificativa_falta).
-- Idempotente.

CREATE OR REPLACE FUNCTION public._trg_presencas_eventos_lista_confirmada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_evento   uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.evento_id ELSE NEW.evento_id END;
  v_paroquia uuid;
  v_fechada  boolean;
BEGIN
  -- Jobs/triggers do servidor (sem usuário) passam.
  IF auth.uid() IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  -- Justificativa de falta pelo próprio membro (RPC abaixo): só o texto muda.
  IF TG_OP = 'UPDATE'
     AND current_setting('lumen.justificativa_falta', true) = '1'
     AND NEW.evento_id = OLD.evento_id
     AND NEW.membro_id = OLD.membro_id
     AND NEW.presente IS NOT DISTINCT FROM OLD.presente
     AND NEW.confirmado_pelo_membro IS NOT DISTINCT FROM OLD.confirmado_pelo_membro
     AND NEW.pontuacao_recebida IS NOT DISTINCT FROM OLD.pontuacao_recebida THEN
    RETURN NEW;
  END IF;

  SELECT paroquia_id, presenca_confirmada_em IS NOT NULL
    INTO v_paroquia, v_fechada
    FROM public.formacoes_eventos WHERE id = v_evento;

  IF coalesce(v_fechada, false) AND NOT public._formacao_pode_gerir(v_paroquia) THEN
    RAISE EXCEPTION 'A lista de presença desta formação já foi confirmada pela coordenação.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_justificar_falta_formacao(p_evento_id uuid, p_justificativa text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_membro uuid := public._portal_membro_id();
  v_txt    text := nullif(btrim(coalesce(p_justificativa, '')), '');
  v_inicio timestamptz;
  v_id     uuid;
BEGIN
  IF v_membro IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'membro_nao_encontrado');
  END IF;
  IF v_txt IS NULL OR length(v_txt) < 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'justificativa_vazia');
  END IF;
  IF length(v_txt) > 300 THEN
    RETURN jsonb_build_object('success', false, 'error', 'justificativa_longa');
  END IF;

  SELECT fe.data_inicio, pe.id INTO v_inicio, v_id
    FROM public.presencas_eventos pe
    JOIN public.formacoes_eventos fe ON fe.id = pe.evento_id
   WHERE pe.evento_id = p_evento_id
     AND pe.membro_id = v_membro
     AND pe.presente IS FALSE
     AND fe.ativo;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_falta_registrada');
  END IF;
  IF v_inicio > now() THEN
    RETURN jsonb_build_object('success', false, 'error', 'evento_futuro');
  END IF;

  PERFORM set_config('lumen.justificativa_falta', '1', true);
  UPDATE public.presencas_eventos SET justificativa = v_txt WHERE id = v_id;
  PERFORM set_config('lumen.justificativa_falta', '', true);

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.portal_justificar_falta_formacao(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.portal_justificar_falta_formacao(uuid, text) TO authenticated;


$mig$;
  ASSERT to_regprocedure('public.portal_justificar_falta_formacao(uuid,text)') IS NOT NULL, 'T261-01 RPC';
  ASSERT NOT has_function_privilege('anon','public.portal_justificar_falta_formacao(uuid,text)','EXECUTE'), 'T261-02 anon';
  ASSERT (SELECT prosrc LIKE '%lumen.justificativa_falta%' FROM pg_proc WHERE oid = 'public._trg_presencas_eventos_lista_confirmada()'::regprocedure), 'T261-03 trigger';
  ASSERT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_presencas_eventos_lista_confirmada'), 'T261-04 trigger ligado';
END
$do$;
NOTIFY pgrst, 'reload schema';
SELECT jsonb_build_object('rpc_justificar', to_regprocedure('public.portal_justificar_falta_formacao(uuid,text)') IS NOT NULL,
  'trigger_atualizado', (SELECT prosrc LIKE '%lumen.justificativa_falta%' FROM pg_proc WHERE oid = 'public._trg_presencas_eventos_lista_confirmada()'::regprocedure))::text AS resultado;
