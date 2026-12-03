-- Migration 255 — Consulta de disponibilidade: só escala quem respondeu "sim"
--
-- Problemas corrigidos:
-- 1) A 251 gravava a resposta em membros.missas_nao_pode_ids, mas o motor de
--    escalas lê a tabela membro_missa_restricoes. Agora a sincronização grava
--    nas duas.
-- 2) Quem foi convidado e NÃO respondeu continuava elegível. Regra nova: sem
--    resposta = não pode. Convidados pendentes ficam bloqueados (em
--    membro_missa_restricoes) nas Missas Padrão da consulta até responderem;
--    ao responder "sim" em algum dia/função a missa é liberada, ao responder
--    "não" em todas as funções do dia ela continua bloqueada.
--
-- "Sincronizar Missas Padrão" (coord_vincular_consulta_missas_padrao) continua
-- idempotente e pode ser clicado quantas vezes for preciso: aplica as respostas
-- já recebidas e bloqueia só quem ainda não respondeu.
-- Obs.: responder "sim" libera a missa mesmo que o membro a tivesse bloqueado
-- manualmente antes. Consultas encerradas mantêm o bloqueio de quem não respondeu.
-- Idempotente. Depende da 251.

-- Bloqueia, nas missas padrão da consulta, os convidados que ainda não responderam.
CREATE OR REPLACE FUNCTION public._consulta_bloquear_pendentes(p_consulta_id UUID)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n INT;
BEGIN
  INSERT INTO public.membro_missa_restricoes (membro_id, missa_padrao_id)
  SELECT DISTINCT d.membro_id, dt.missa_padrao_id
    FROM public.consulta_disponibilidade_destinatarios d
    JOIN public.consulta_disponibilidade_datas dt ON dt.consulta_id = d.consulta_id
   WHERE d.consulta_id = p_consulta_id
     AND d.respondido_em IS NULL
     AND dt.missa_padrao_id IS NOT NULL
  ON CONFLICT (membro_id, missa_padrao_id) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.membros m
     SET missas_nao_pode_ids = (
           SELECT COALESCE(array_agg(DISTINCT id), '{}')
             FROM unnest(m.missas_nao_pode_ids || ARRAY(
                    SELECT dt.missa_padrao_id FROM public.consulta_disponibilidade_datas dt
                     WHERE dt.consulta_id = p_consulta_id AND dt.missa_padrao_id IS NOT NULL)) AS id)
   WHERE m.id IN (SELECT membro_id FROM public.consulta_disponibilidade_destinatarios
                   WHERE consulta_id = p_consulta_id AND respondido_em IS NULL);
  RETURN v_n;
END;
$$;

-- Reflete a resposta do membro nas duas fontes (coluna legada e tabela do motor).
CREATE OR REPLACE FUNCTION public._consulta_sincronizar_membro(p_consulta_id UUID, p_membro_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bloquear UUID[];
  v_liberar  UUID[];
BEGIN
  SELECT COALESCE(array_agg(x.missa_padrao_id) FILTER (WHERE x.todas_nao), '{}'),
         COALESCE(array_agg(x.missa_padrao_id) FILTER (WHERE NOT x.todas_nao), '{}')
    INTO v_bloquear, v_liberar
  FROM (
    SELECT dt.missa_padrao_id, bool_and(NOT r.disponivel) AS todas_nao
      FROM public.consulta_disponibilidade_datas dt
      JOIN public.consulta_disponibilidade_respostas r
        ON r.consulta_id = dt.consulta_id AND r.data = dt.data AND r.membro_id = p_membro_id
     WHERE dt.consulta_id = p_consulta_id AND dt.missa_padrao_id IS NOT NULL
     GROUP BY dt.missa_padrao_id
  ) x;

  IF cardinality(v_bloquear) = 0 AND cardinality(v_liberar) = 0 THEN RETURN; END IF;

  UPDATE public.membros m
     SET missas_nao_pode_ids = (
           SELECT COALESCE(array_agg(DISTINCT id), '{}')
             FROM unnest(m.missas_nao_pode_ids || v_bloquear) AS id
            WHERE NOT (id = ANY (v_liberar))
         )
   WHERE m.id = p_membro_id;

  DELETE FROM public.membro_missa_restricoes
   WHERE membro_id = p_membro_id AND missa_padrao_id = ANY (v_liberar);

  INSERT INTO public.membro_missa_restricoes (membro_id, missa_padrao_id)
  SELECT p_membro_id, b FROM unnest(v_bloquear) AS b
  ON CONFLICT (membro_id, missa_padrao_id) DO NOTHING;
END;
$$;

-- Sincronizar: vincula, aplica respostas e bloqueia quem não respondeu.
CREATE OR REPLACE FUNCTION public.coord_vincular_consulta_missas_padrao(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c        public.consultas_disponibilidade%ROWTYPE;
  v_criadas  INT;
  v_m        UUID;
  v_bloq     INT;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
  IF NOT public._consulta_gestor(v_c.paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  IF NOT v_c.recorrente THEN
    RAISE EXCEPTION 'Só consultas sem data final (recorrentes) viram Missas Padrão';
  END IF;
  IF v_c.status = 'rascunho' THEN
    RAISE EXCEPTION 'Publique a consulta antes de vinculá-la às Missas Padrão';
  END IF;

  v_criadas := public._consulta_vincular_missas_padrao(p_consulta_id);
  FOR v_m IN SELECT membro_id FROM public.consulta_disponibilidade_destinatarios
              WHERE consulta_id = p_consulta_id AND respondido_em IS NOT NULL LOOP
    PERFORM public._consulta_sincronizar_membro(p_consulta_id, v_m);
  END LOOP;
  v_bloq := public._consulta_bloquear_pendentes(p_consulta_id);
  RETURN jsonb_build_object('ok', true, 'vinculadas', v_criadas, 'bloqueios_pendentes', v_bloq);
END;
$$;

-- Publicar também bloqueia os convidados (ninguém respondeu ainda).
DO $$
DECLARE v_def TEXT;
BEGIN
  SELECT pg_get_functiondef('public.coord_publicar_consulta(uuid)'::regprocedure) INTO v_def;
  IF position('_consulta_bloquear_pendentes' IN v_def) = 0 THEN
    v_def := replace(v_def,
      'PERFORM public._consulta_vincular_missas_padrao(v_c.id);',
      'PERFORM public._consulta_vincular_missas_padrao(v_c.id);' || E'\n  ' ||
      'PERFORM public._consulta_bloquear_pendentes(v_c.id);');
    IF position('_consulta_bloquear_pendentes' IN v_def) = 0 THEN
      RAISE EXCEPTION 'Não foi possível atualizar coord_publicar_consulta';
    END IF;
    EXECUTE v_def;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public._consulta_bloquear_pendentes(UUID)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._consulta_sincronizar_membro(UUID, UUID)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coord_vincular_consulta_missas_padrao(UUID)    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coord_vincular_consulta_missas_padrao(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
