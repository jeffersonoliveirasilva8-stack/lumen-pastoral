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

  -- ===== testes (tudo revertido no fim) =====
  SELECT auth_user_id INTO v_uid FROM public.membros
   WHERE ativo AND tipo_acesso IN ('coordenador','vice') AND auth_user_id IS NOT NULL LIMIT 1;
  IF v_uid IS NULL THEN RAISE EXCEPTION 'TESTE: sem coordenador com login'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role','authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);

  SELECT id INTO v_esc FROM public.escalas WHERE solene AND data = '2026-12-12' LIMIT 1;
  SELECT array_agg(id) INTO v_dois FROM (
    SELECT m.id FROM public.membros m
    WHERE m.ativo AND m.paroquia_id = (SELECT paroquia_id FROM public.escalas WHERE id = v_esc)
      AND NOT EXISTS (SELECT 1 FROM public.escala_membros em WHERE em.escala_id = v_esc AND em.membro_id = m.id AND (em.ativo IS NULL OR em.ativo))
    ORDER BY m.nome LIMIT 2) s;
  SELECT score INTO v_s0 FROM public.membros WHERE id = v_dois[1];

  -- 1. dois paramentados
  v_r := public.coord_registrar_paramentados(v_esc, v_dois);
  IF (v_r->>'novos')::int <> 2 THEN RAISE EXCEPTION 'T1 novos: %', v_r; END IF;
  SELECT count(*), min(pontos) INTO v_n, v_p FROM public.historico_participacoes
   WHERE escala_id = v_esc AND membro_id = ANY(v_dois) AND tipo_evento = 'convocacao_solene' AND NOT anulada;
  IF v_n <> 2 THEN RAISE EXCEPTION 'T1 historico: %', v_n; END IF;
  SELECT score INTO v_s1 FROM public.membros WHERE id = v_dois[1];
  IF v_s1 - v_s0 <> v_p OR v_p <> public._get_pontos_status((SELECT paroquia_id FROM public.escalas WHERE id=v_esc), 'presente', true, false) THEN
    RAISE EXCEPTION 'T1 pontos: antes % depois % pontos %', v_s0, v_s1, v_p; END IF;

  -- 2. repetir não duplica
  v_r := public.coord_registrar_paramentados(v_esc, v_dois);
  IF (v_r->>'novos')::int <> 0 THEN RAISE EXCEPTION 'T2: %', v_r; END IF;
  IF (SELECT score FROM public.membros WHERE id = v_dois[1]) <> v_s1 THEN RAISE EXCEPTION 'T2 score mudou'; END IF;

  -- 3. tirar o primeiro: volta ao score original
  v_r := public.coord_registrar_paramentados(v_esc, ARRAY[v_dois[2]]);
  IF (v_r->>'removidos')::int <> 1 THEN RAISE EXCEPTION 'T3: %', v_r; END IF;
  IF (SELECT score FROM public.membros WHERE id = v_dois[1]) <> v_s0 THEN RAISE EXCEPTION 'T3 score nao voltou'; END IF;

  -- 4. quem tem função é recusado
  BEGIN
    PERFORM public.coord_registrar_paramentados(v_esc, ARRAY[(SELECT membro_id FROM public.escala_membros WHERE escala_id = v_esc AND ativo LIMIT 1)]);
    RAISE EXCEPTION 'T4 deveria recusar';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'Já têm função%' THEN RAISE; END IF;
  END;

  -- 5. rascunho futuro é recusado
  BEGIN
    PERFORM public.coord_registrar_paramentados((SELECT id FROM public.escalas WHERE solene AND data = '2026-12-24' LIMIT 1), ARRAY[]::uuid[]);
    RAISE EXCEPTION 'T5 deveria recusar';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'A escala precisa%' THEN RAISE; END IF;
  END;

  -- 6. membro comum (sem cargo) é recusado
  SELECT auth_user_id INTO v_uid FROM public.membros
   WHERE ativo AND tipo_acesso = 'membro' AND auth_user_id IS NOT NULL LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role','authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
  BEGIN
    PERFORM public.coord_registrar_paramentados(v_esc, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'T6 deveria recusar';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'Permissão negada%' THEN RAISE; END IF;
  END;

  RAISE EXCEPTION 'ENSAIO_OK_ROLLBACK: migration 262 e 6/6 testes passaram; tudo revertido.';
END $do$;
