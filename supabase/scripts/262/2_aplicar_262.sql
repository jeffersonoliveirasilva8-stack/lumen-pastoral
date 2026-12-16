DO $do$
DECLARE v_uid uuid; v_esc uuid; v_dois uuid[]; v_r jsonb; v_n int; v_p int; v_s0 int; v_s1 int;
BEGIN
  SET LOCAL statement_timeout = '60s';
  EXECUTE $mig$-- Migration 262 — Presença de quem foi paramentado (sem função) nas Missas Solenes
--
-- Pedido do Jeff (16/12/2026): a coordenação precisa confirmar a presença dos
-- membros que se paramentaram numa solene sem ter função na escala, e eles
-- recebem a mesma pontuação de quem serviu com função. Vale também para as
-- solenes que já passaram (escalas arquivadas).
--
-- Como funciona:
--   • coord_registrar_paramentados(p_escala_id, p_membro_ids) recebe a lista
--     COMPLETA de quem foi paramentado sem função.
--   • Cada membro da lista vira uma linha em escala_convocacoes com
--     status 'presente' e paramentado = true. O trigger já existente
--     (_trigger_pontuar_convocacao) grava o histórico 'convocacao_solene' com os
--     pontos de presença em solene (ou com bispo), que são os mesmos de quem tem
--     função na missa.
--   • Quem sai da lista perde o registro: os pontos do histórico vão a 0 e a
--     linha de convocação é apagada (o trigger de delete anula o histórico).
--   • Quem tem função ativa na escala é recusado: a presença dele é registrada
--     no "Registrar presenças" de sempre.
--
-- Só para escalas solenes, publicadas ou arquivadas, com data até hoje.
-- Não mexe em escalas com convocação geral (essas usam registrar_comparecimento_solene).

CREATE OR REPLACE FUNCTION public.coord_registrar_paramentados(
  p_escala_id  UUID,
  p_membro_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_id   UUID := auth.uid();
  v_caller    UUID;
  v_e         public.escalas%ROWTYPE;
  v_ids       UUID[] := COALESCE(p_membro_ids, ARRAY[]::UUID[]);
  v_invalido  TEXT;
  v_inseridos INT := 0;
  v_removidos INT := 0;
BEGIN
  IF v_auth_id IS NULL THEN
    RAISE EXCEPTION 'Não autenticado';
  END IF;

  SELECT * INTO v_e FROM public.escalas WHERE id = p_escala_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Escala não encontrada';
  END IF;

  v_caller := public._portal_membro_id();
  IF NOT (
    public._portal_is_admin(v_e.paroquia_id)
    OR public._portal_is_coord(v_caller)
    OR EXISTS (SELECT 1 FROM public.membros
               WHERE id = v_caller AND paroquia_id = v_e.paroquia_id AND ativo = true
                 AND tipo_acesso IN ('vice', 'coordenador', 'auxiliar'))
  ) THEN
    RAISE EXCEPTION 'Permissão negada: apenas coordenação e secretaria registram os paramentados';
  END IF;

  IF NOT COALESCE(v_e.solene, false) THEN
    RAISE EXCEPTION 'Só Missas Solenes têm registro de paramentados';
  END IF;
  IF COALESCE(v_e.tem_convocacao_geral, false) THEN
    RAISE EXCEPTION 'Esta solene usa convocação geral: registre pelo comparecimento da convocação';
  END IF;
  IF v_e.status NOT IN ('publicada', 'arquivada') THEN
    RAISE EXCEPTION 'A escala precisa estar publicada ou arquivada (status: %)', v_e.status;
  END IF;
  IF v_e.data > CURRENT_DATE THEN
    RAISE EXCEPTION 'Esta celebração ainda não aconteceu (%)', v_e.data;
  END IF;

  -- Todos os membros precisam ser ativos da mesma paróquia
  SELECT string_agg(x::text, ', ') INTO v_invalido
  FROM unnest(v_ids) x
  WHERE NOT EXISTS (SELECT 1 FROM public.membros m
                    WHERE m.id = x AND m.paroquia_id = v_e.paroquia_id AND m.ativo = true);
  IF v_invalido IS NOT NULL THEN
    RAISE EXCEPTION 'Membro inválido ou inativo: %', v_invalido;
  END IF;

  -- Quem tem função ativa registra presença pela escala, não aqui
  SELECT string_agg(m.nome, ', ') INTO v_invalido
  FROM public.escala_membros em
  JOIN public.membros m ON m.id = em.membro_id
  WHERE em.escala_id = p_escala_id
    AND (em.ativo IS NULL OR em.ativo = true)
    AND em.membro_id = ANY(v_ids);
  IF v_invalido IS NOT NULL THEN
    RAISE EXCEPTION 'Já têm função nesta missa (registre em "Registrar presenças"): %', v_invalido;
  END IF;

  -- 1. Remove quem saiu da lista: zera os pontos e apaga a convocação
  --    (o trigger on_escala_convocacao_delete anula o histórico).
  UPDATE public.historico_participacoes hp
  SET pontos = 0
  FROM public.escala_convocacoes c
  WHERE c.escala_id = p_escala_id
    AND c.paramentado = true
    AND NOT (c.membro_id = ANY(v_ids))
    AND hp.membro_id = c.membro_id
    AND hp.escala_id = p_escala_id
    AND hp.tipo_evento = 'convocacao_solene';

  WITH d AS (
    DELETE FROM public.escala_convocacoes c
    WHERE c.escala_id = p_escala_id
      AND c.paramentado = true
      AND NOT (c.membro_id = ANY(v_ids))
    RETURNING 1
  )
  SELECT count(*) INTO v_removidos FROM d;

  -- 2. Novos: cria a convocação como 'convocado' e passa a 'presente'
  --    (o trigger de pontuação só dispara em UPDATE de status).
  WITH ins AS (
    INSERT INTO public.escala_convocacoes
      (escala_id, membro_id, paroquia_id, status, paramentado, convocado_por)
    SELECT p_escala_id, x, v_e.paroquia_id, 'convocado', true, v_auth_id
    FROM unnest(v_ids) x
    ON CONFLICT (escala_id, membro_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inseridos FROM ins;

  UPDATE public.escala_convocacoes
  SET status                  = 'presente',
      paramentado             = true,
      presenca_registrada_por = v_auth_id,
      presenca_registrada_em  = now()
  WHERE escala_id = p_escala_id
    AND membro_id = ANY(v_ids)
    AND status <> 'presente';

  RETURN jsonb_build_object(
    'success',    true,
    'total',      cardinality(v_ids),
    'novos',      v_inseridos,
    'removidos',  v_removidos
  );
END;
$$;

REVOKE ALL ON FUNCTION public.coord_registrar_paramentados(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coord_registrar_paramentados(UUID, UUID[]) TO authenticated;

COMMENT ON FUNCTION public.coord_registrar_paramentados(UUID, UUID[]) IS
  'Migration 262: registra quem foi paramentado sem função numa solene (lista completa). Pontua como presença em solene.';
$mig$;

  RAISE NOTICE 'migration 262 aplicada';
END $do$;
