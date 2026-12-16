DO $do$
DECLARE v_uid uuid; v_esc uuid; v_par uuid; v_dois uuid[]; v_ev uuid; v_r jsonb;
BEGIN
  SET LOCAL statement_timeout = $t$60s$t$;
  IF to_regprocedure($t$public.coord_registrar_paramentados(uuid,uuid[])$t$) IS NULL THEN
    RAISE EXCEPTION $t$ABORTADO_SEM_ALTERAR: migration 262 não está aplicada$t$;
  END IF;
  EXECUTE $mig$-- Migration 263 — Paramentados em solenes: trava contra ponto em dobro
--
-- Decisão de 16/12/2026: ficam as duas formas de dar presença a quem foi paramentado
-- sem função numa solene: o bloco "Paramentados sem função" da escala (migration 262,
-- escala_convocacoes → histórico 'convocacao_solene') e a presença do evento da solene
-- na aba Presenças (histórico 'solenidade'). Esta migration faz a 262 recusar quem já
-- pontuou pela outra forma na mesma missa. A trava no sentido contrário fica no
-- trigger da aba Presenças (o do outro PR deve ignorar quem já tem
-- escala_convocacoes paramentado/presente na escala).
-- Idempotente: só redefine a função.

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

  -- Trava contra ponto em dobro (migration 263): quem já pontuou nesta missa pela
  -- presença do evento da solene (aba Presenças, tipo_evento 'solenidade') não entra aqui.
  SELECT string_agg(DISTINCT m.nome, ', ') INTO v_invalido
  FROM public.historico_participacoes hp
  JOIN public.formacoes_eventos fe ON fe.id = hp.referencia_id AND fe.escala_id = p_escala_id
  JOIN public.membros m ON m.id = hp.membro_id
  WHERE hp.tipo_evento = 'solenidade'
    AND NOT COALESCE(hp.anulada, false)
    AND hp.membro_id = ANY(v_ids);
  IF v_invalido IS NOT NULL THEN
    RAISE EXCEPTION 'Já pontuaram nesta missa pela presença do evento (aba Presenças): %', v_invalido;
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
$mig$;

  SELECT auth_user_id INTO v_uid FROM public.membros
   WHERE ativo AND tipo_acesso IN ($t$coordenador$t$,$t$vice$t$) AND auth_user_id IS NOT NULL LIMIT 1;
  PERFORM set_config($t$request.jwt.claims$t$, json_build_object($t$sub$t$, v_uid, $t$role$t$,$t$authenticated$t$)::text, true);
  PERFORM set_config($t$request.jwt.claim.sub$t$, v_uid::text, true);
  SELECT id, paroquia_id INTO v_esc, v_par FROM public.escalas WHERE solene AND data = $t$2026-12-12$t$ LIMIT 1;
  SELECT array_agg(id) INTO v_dois FROM (
    SELECT m.id FROM public.membros m WHERE m.ativo AND m.paroquia_id = v_par
      AND NOT EXISTS (SELECT 1 FROM public.escala_membros em WHERE em.escala_id = v_esc AND em.membro_id = m.id AND (em.ativo IS NULL OR em.ativo))
    ORDER BY m.nome LIMIT 2) s;
  INSERT INTO public.formacoes_eventos (paroquia_id, titulo, tipo, data_inicio, escala_id)
    VALUES (v_par, $t$teste$t$, $t$formacao$t$, $t$2026-12-12 18:00$t$, v_esc) RETURNING id INTO v_ev;
  INSERT INTO public.historico_participacoes (paroquia_id, membro_id, tipo_evento, origem, referencia_id, presenca, data, pontos)
    VALUES (v_par, v_dois[1], $t$solenidade$t$, $t$agenda$t$, v_ev, $t$presente$t$, $t$2026-12-12$t$, 12);
  -- T1: quem já pontuou pela aba Presenças é recusado
  BEGIN
    PERFORM public.coord_registrar_paramentados(v_esc, v_dois);
    RAISE EXCEPTION $t$T1 deveria recusar$t$;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE $t$Já pontuaram%$t$ THEN RAISE; END IF;
  END;
  -- T2: o outro passa normalmente
  v_r := public.coord_registrar_paramentados(v_esc, ARRAY[v_dois[2]]);
  IF (v_r->>$t$novos$t$)::int <> 1 THEN RAISE EXCEPTION $t$T2: %$t$, v_r; END IF;
  RAISE EXCEPTION $t$ENSAIO_OK_ROLLBACK: migration 263 e 2/2 testes passaram; tudo revertido.$t$;
END $do$;
