-- Migration 256 — Menos de 48h: no lugar da recusa, o membro indica o substituto
--
-- Regra (pedido do Jeff, 01/12/2026): quando faltam menos de
-- paroquia_config_escalas.substituicao_horas_antes horas (padrão 48h) para a
-- escala, o membro NÃO pode mais recusar (isso já era bloqueado pela 238 em
-- portal_recusar_escala, que continua igual). A única saída passa a ser
-- indicar quem vai no lugar; a troca só vale depois que a coordenação aprova.
-- Fora da janela a recusa continua como está.
--
-- 1. substituicoes.indicado_pelo_solicitante: marca a troca indicada pelo
--    próprio membro (status 'com_voluntario' já com substituto_id preenchido).
-- 2. _substituto_indicavel: regras de quem pode ser indicado (mesma paróquia,
--    ativo, mesma função, ainda não escalado nesta celebração, sem
--    indisponibilidade na data).
-- 3. portal_buscar_substitutos_escala: lista quem pode ser indicado.
-- 4. portal_indicar_substituto: cria a solicitação com o substituto escolhido.
--    O trigger de INSERT já avisa a coordenação (in-app + push); o indicado
--    recebe um aviso in-app. A escala NÃO muda até a aprovação.
-- 5. coord_rejeitar_substituicao (base: 141): rejeitar uma troca indicada
--    pelo membro encerra o pedido ('rejeitada'): o membro continua escalado e
--    pode indicar outra pessoa. O indicado é avisado. Demais casos iguais à 141.
-- 6. coord_get_substituicoes (base: 239): devolve indicado_pelo_solicitante.
-- 7. portal_membro_get_escalas_publicadas (base: 238): devolve
--    substituicao_status e substituto_indicado_nome da vaga do próprio membro.
--
-- Aprovação: coord_aprovar_substituicao (116) já trata 'com_voluntario' —
-- desativa a linha do solicitante e coloca o substituto como confirmado; os
-- triggers de aprovada/rejeitada já avisam solicitante e substituto.
-- Idempotente (ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE, DROP IF EXISTS).

-- ── 1. Coluna ────────────────────────────────────────────────────────────────
ALTER TABLE public.substituicoes
  ADD COLUMN IF NOT EXISTS indicado_pelo_solicitante BOOLEAN NOT NULL DEFAULT false;

-- ── 2. _substituto_indicavel ─────────────────────────────────────────────────
-- Devolve NULL quando p_substituto_id pode assumir a vaga p_escala_membro_id,
-- senão o código do motivo.
CREATE OR REPLACE FUNCTION public._substituto_indicavel(
  p_escala_membro_id UUID,
  p_substituto_id    UUID
)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_escala_id     UUID;
  v_ministerio_id UUID;
  v_membro_id     UUID;
  v_paroquia_id   UUID;
  v_data          DATE;
BEGIN
  SELECT em.escala_id, em.ministerio_id, em.membro_id, e.paroquia_id, e.data
    INTO v_escala_id, v_ministerio_id, v_membro_id, v_paroquia_id, v_data
  FROM public.escala_membros em
  JOIN public.escalas e ON e.id = em.escala_id
  WHERE em.id = p_escala_membro_id;

  IF NOT FOUND THEN RETURN 'escala_membro_not_found'; END IF;

  IF p_substituto_id IS NULL OR p_substituto_id = v_membro_id THEN
    RETURN 'membro_invalido';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.membros m
    WHERE m.id = p_substituto_id AND m.paroquia_id = v_paroquia_id AND m.ativo = true
  ) THEN
    RETURN 'membro_invalido';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.membro_ministerios mm
    WHERE mm.membro_id = p_substituto_id AND mm.ministerio_id = v_ministerio_id
  ) THEN
    RETURN 'fora_do_ministerio';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.escala_membros em2
    WHERE em2.escala_id = v_escala_id
      AND em2.membro_id = p_substituto_id
      AND COALESCE(em2.ativo, true) = true
      AND em2.status NOT IN ('recusado', 'faltou')
  ) THEN
    RETURN 'ja_escalado_nesta_escala';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.indisponibilidades i
    WHERE i.membro_id = p_substituto_id
      AND i.data = v_data
      AND COALESCE(i.cancelada, false) = false
  ) THEN
    RETURN 'indisponivel_na_data';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._substituto_indicavel(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ── 3. portal_buscar_substitutos_escala ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.portal_buscar_substitutos_escala(
  p_escala_membro_id UUID
)
RETURNS TABLE(membro_id UUID, nome TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_auth_id       UUID := auth.uid();
  v_membro_id     UUID;
  v_paroquia_id   UUID;
  v_ministerio_id UUID;
BEGIN
  IF v_auth_id IS NULL THEN RETURN; END IF;

  SELECT m.id, m.paroquia_id INTO v_membro_id, v_paroquia_id
  FROM public.membros m
  WHERE (m.auth_user_id = v_auth_id
         OR LOWER(TRIM(COALESCE(m.email,''))) = LOWER(TRIM(COALESCE(auth.email(),''))))
    AND m.ativo = true
  LIMIT 1;

  IF v_membro_id IS NULL THEN RETURN; END IF;

  -- Só a própria vaga
  SELECT em.ministerio_id INTO v_ministerio_id
  FROM public.escala_membros em
  WHERE em.id = p_escala_membro_id AND em.membro_id = v_membro_id;

  IF v_ministerio_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT m.id, m.nome
  FROM public.membros m
  JOIN public.membro_ministerios mm
    ON mm.membro_id = m.id AND mm.ministerio_id = v_ministerio_id
  WHERE m.paroquia_id = v_paroquia_id
    AND m.ativo = true
    AND m.id <> v_membro_id
    AND public._substituto_indicavel(p_escala_membro_id, m.id) IS NULL
  ORDER BY m.nome;
END;
$$;

GRANT EXECUTE ON FUNCTION public.portal_buscar_substitutos_escala(UUID) TO authenticated;

-- ── 4. portal_indicar_substituto ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.portal_indicar_substituto(
  p_escala_membro_id UUID,
  p_substituto_id    UUID,
  p_motivo           TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_membro_id       UUID;
  v_membro_nome     TEXT;
  v_paroquia_id     UUID;
  v_escala_id       UUID;
  v_escala_data     DATE;
  v_escala_hora     TIME;
  v_escala_titulo   TEXT;
  v_em_status       TEXT;
  v_em_ativo        BOOLEAN;
  v_escala_datetime TIMESTAMPTZ;
  v_erro            TEXT;
  v_subst_id        UUID;
  v_sub_nome        TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  IF p_motivo IS NULL OR trim(p_motivo) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'motivo_obrigatorio');
  END IF;

  SELECT m.id, m.nome INTO v_membro_id, v_membro_nome
  FROM public.membros m
  WHERE (m.auth_user_id = auth.uid()
         OR lower(trim(coalesce(m.email,''))) = lower(trim(coalesce(auth.email(),''))))
    AND m.ativo = true
  LIMIT 1;

  IF v_membro_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'membro_nao_encontrado');
  END IF;

  -- Trava a vaga para serializar pedidos simultâneos
  SELECT em.escala_id, e.paroquia_id, e.data, e.hora_inicio, e.titulo, em.status,
         COALESCE(em.ativo, true)
    INTO v_escala_id, v_paroquia_id, v_escala_data, v_escala_hora, v_escala_titulo,
         v_em_status, v_em_ativo
  FROM public.escala_membros em
  JOIN public.escalas e ON e.id = em.escala_id
  WHERE em.id = p_escala_membro_id AND em.membro_id = v_membro_id
  FOR UPDATE OF em;

  IF NOT FOUND OR NOT v_em_ativo THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  IF v_em_status NOT IN ('pendente', 'confirmado') THEN
    RETURN jsonb_build_object('success', false, 'error', 'status_invalido');
  END IF;

  v_escala_datetime := (v_escala_data::TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')
                       + COALESCE(v_escala_hora, '00:00:00'::TIME);
  IF v_escala_datetime <= clock_timestamp() THEN
    RETURN jsonb_build_object('success', false, 'error', 'escala_passada');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.substituicoes
    WHERE escala_membro_id = p_escala_membro_id
      AND status NOT IN ('cancelada', 'rejeitada')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'substituicao_ja_ativa');
  END IF;

  v_erro := public._substituto_indicavel(p_escala_membro_id, p_substituto_id);
  IF v_erro IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_erro);
  END IF;

  SELECT nome INTO v_sub_nome FROM public.membros WHERE id = p_substituto_id;

  INSERT INTO public.substituicoes
    (paroquia_id, escala_id, escala_membro_id, solicitante_id, motivo_solicitacao,
     status, substituto_id, substituto_sugerido_id, indicado_pelo_solicitante,
     aberta_para_membros)
  VALUES
    (v_paroquia_id, v_escala_id, p_escala_membro_id, v_membro_id, trim(p_motivo),
     'com_voluntario', p_substituto_id, p_substituto_id, true,
     false)
  RETURNING id INTO v_subst_id;

  INSERT INTO public.historico_substituicoes (substituicao_id, acao, actor_id, detalhes)
  VALUES (v_subst_id, 'indicado_pelo_membro', v_membro_id,
    jsonb_build_object('substituto_id', p_substituto_id, 'motivo', trim(p_motivo)));

  -- Aviso ao indicado (a coordenação é avisada pelo trigger de INSERT)
  INSERT INTO public.notificacoes
    (paroquia_id, destinatario_id, titulo, mensagem, tipo, lida, apenas_admin, link_referencia)
  VALUES (
    v_paroquia_id, p_substituto_id,
    'Você foi indicado como substituto',
    format('%s indicou você para ir no lugar dele(a) em "%s" (%s). A coordenação ainda vai aprovar a troca; você será avisado.',
           COALESCE(v_membro_nome, 'Um membro'), COALESCE(v_escala_titulo, '—'),
           to_char(v_escala_data, 'DD/MM/YYYY')),
    'aviso', false, false, '/portal-membro/substituicoes'
  );

  RETURN jsonb_build_object(
    'success',         true,
    'substituicao_id', v_subst_id,
    'substituto_nome', v_sub_nome
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.portal_indicar_substituto(UUID, UUID, TEXT) TO authenticated;

-- ── 5. coord_rejeitar_substituicao (base: 141) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.coord_rejeitar_substituicao(
  p_substituicao_id UUID,
  p_motivo          TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_auth_id    UUID := auth.uid();
  v_coord_id   UUID;
  v_subst      public.substituicoes%ROWTYPE;
  v_acao       TEXT;
  v_titulo     TEXT;
  v_data       DATE;
BEGIN
  IF v_auth_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  SELECT id INTO v_coord_id FROM public.membros
  WHERE (auth_user_id = v_auth_id OR LOWER(TRIM(COALESCE(email,''))) = LOWER(TRIM(COALESCE(auth.email(),''))))
    AND ativo = true LIMIT 1;

  SELECT * INTO v_subst FROM public.substituicoes WHERE id = p_substituicao_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'substituicao_not_found');
  END IF;

  IF NOT public.is_coordenador_da_paroquia(v_subst.paroquia_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  IF v_subst.status NOT IN ('solicitada', 'com_voluntario') THEN
    RETURN jsonb_build_object('success', false, 'error', 'nao_rejeitavel', 'status', v_subst.status);
  END IF;

  IF v_subst.status = 'com_voluntario' AND v_subst.indicado_pelo_solicitante THEN
    -- Troca indicada pelo próprio membro (janela de 48h): rejeitar encerra o
    -- pedido. O membro continua escalado e pode indicar outra pessoa.
    v_acao := 'rejeitada';
    UPDATE public.substituicoes
    SET status = 'rejeitada', motivo_rejeicao = p_motivo, updated_at = now()
    WHERE id = p_substituicao_id;

    INSERT INTO public.historico_substituicoes (substituicao_id, acao, actor_id, detalhes)
    VALUES (p_substituicao_id, 'indicacao_rejeitada', v_coord_id,
      jsonb_build_object('motivo', p_motivo, 'substituto_id', v_subst.substituto_id));

    IF v_subst.substituto_id IS NOT NULL THEN
      SELECT e.titulo, e.data INTO v_titulo, v_data
      FROM public.escala_membros em JOIN public.escalas e ON e.id = em.escala_id
      WHERE em.id = v_subst.escala_membro_id;

      INSERT INTO public.notificacoes
        (paroquia_id, destinatario_id, titulo, mensagem, tipo, lida, apenas_admin, link_referencia)
      VALUES (
        v_subst.paroquia_id, v_subst.substituto_id,
        'Troca não aprovada',
        format('A coordenação não aprovou a troca em "%s" (%s). Você não foi escalado.',
               COALESCE(v_titulo, '—'), to_char(v_data, 'DD/MM/YYYY')),
        'aviso', false, false, '/portal-membro/substituicoes'
      );
    END IF;
  ELSIF v_subst.status = 'com_voluntario' THEN
    -- Rejeita o voluntário: volta para aberta, preserva o ID do voluntário
    -- rejeitado no histórico para auditoria
    v_acao := 'voluntario_rejeitado';
    UPDATE public.substituicoes
    SET status = 'solicitada', substituto_id = NULL, motivo_rejeicao = p_motivo,
        updated_at = now()
    WHERE id = p_substituicao_id;

    INSERT INTO public.historico_substituicoes (substituicao_id, acao, actor_id, detalhes)
    VALUES (p_substituicao_id, 'voluntario_rejeitado', v_coord_id,
      jsonb_build_object('motivo', p_motivo, 'substituto_id', v_subst.substituto_id));
  ELSE
    -- Sem voluntário: rejeita a solicitação inteira
    v_acao := 'rejeitada';
    UPDATE public.substituicoes
    SET status = 'rejeitada', motivo_rejeicao = p_motivo, updated_at = now()
    WHERE id = p_substituicao_id;

    INSERT INTO public.historico_substituicoes (substituicao_id, acao, actor_id, detalhes)
    VALUES (p_substituicao_id, 'rejeitada', v_coord_id,
      jsonb_build_object('motivo', p_motivo));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'acao', v_acao,
    'substituto_id', v_subst.substituto_id
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.coord_rejeitar_substituicao(UUID, TEXT) TO authenticated;

-- ── 6. coord_get_substituicoes (base: 239) + indicado_pelo_solicitante ──────
DROP FUNCTION IF EXISTS public.coord_get_substituicoes(TEXT);

CREATE OR REPLACE FUNCTION public.coord_get_substituicoes(
  p_status TEXT DEFAULT NULL
)
RETURNS TABLE(
  id                       UUID,
  status                   TEXT,
  motivo_solicitacao       TEXT,
  motivo_rejeicao          TEXT,
  aprovado_em              TIMESTAMPTZ,
  created_at               TIMESTAMPTZ,
  recusado_em              TIMESTAMPTZ,
  escala_id                UUID,
  escala_titulo            TEXT,
  escala_data              DATE,
  ministerio_id            UUID,
  ministerio_nome          TEXT,
  ministerio_cor           TEXT,
  solicitante_nome         TEXT,
  substituto_nome          TEXT,
  substituto_sugerido_nome TEXT,
  aprovador_nome           TEXT,
  aberta_para_membros      BOOLEAN,
  solene                   BOOLEAN,
  indicado_pelo_solicitante BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid         UUID := auth.uid();
  v_paroquia_id UUID;
  v_is_allowed  BOOLEAN := false;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;

  -- 0. Lookup via profiles
  SELECT p.paroquia_id INTO v_paroquia_id
  FROM public.profiles p
  WHERE p.id = v_uid AND p.paroquia_id IS NOT NULL
  LIMIT 1;
  IF v_paroquia_id IS NOT NULL THEN v_is_allowed := true; END IF;

  -- 1. Admin/coordenador via user_roles
  IF v_paroquia_id IS NULL THEN
    SELECT ur.paroquia_id INTO v_paroquia_id
    FROM public.user_roles ur
    WHERE ur.user_id = v_uid
      AND ur.role IN ('super_admin', 'admin_paroquial', 'lider', 'coordenador')
    LIMIT 1;
    IF v_paroquia_id IS NOT NULL THEN v_is_allowed := true; END IF;
  END IF;

  -- 2. Coordenador/admin via membros.tipo_acesso
  IF v_paroquia_id IS NULL THEN
    SELECT m.paroquia_id INTO v_paroquia_id
    FROM public.membros m
    WHERE (m.auth_user_id = v_uid
           OR LOWER(TRIM(COALESCE(m.email,''))) = LOWER(TRIM(COALESCE(auth.email(),''))))
      AND m.ativo = true
      AND m.tipo_acesso IN ('auxiliar', 'coordenador', 'administrador')
    LIMIT 1;
    IF v_paroquia_id IS NOT NULL THEN v_is_allowed := true; END IF;
  END IF;

  -- 3. Coordenador via tabela coordenadores
  IF v_paroquia_id IS NULL THEN
    SELECT c.paroquia_id INTO v_paroquia_id
    FROM public.coordenadores c
    JOIN public.membros m ON m.id = c.membro_id
    WHERE (m.auth_user_id = v_uid
           OR LOWER(TRIM(COALESCE(m.email,''))) = LOWER(TRIM(COALESCE(auth.email(),''))))
      AND c.ativo = true
    LIMIT 1;
    IF v_paroquia_id IS NOT NULL THEN v_is_allowed := true; END IF;
  END IF;

  IF NOT v_is_allowed OR v_paroquia_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.status,
    s.motivo_solicitacao,
    s.motivo_rejeicao,
    s.aprovado_em,
    s.created_at,
    em.recusado_em,
    em.escala_id,
    e.titulo      AS escala_titulo,
    e.data        AS escala_data,
    em.ministerio_id,
    min.nome      AS ministerio_nome,
    min.cor       AS ministerio_cor,
    ms.nome       AS solicitante_nome,
    mv.nome       AS substituto_nome,
    msugg.nome    AS substituto_sugerido_nome,
    ma.nome       AS aprovador_nome,
    COALESCE(s.aberta_para_membros, false) AS aberta_para_membros,
    COALESCE(e.solene, false)              AS solene,
    COALESCE(s.indicado_pelo_solicitante, false) AS indicado_pelo_solicitante
  FROM public.substituicoes s
  JOIN public.escala_membros em   ON em.id   = s.escala_membro_id
  JOIN public.escalas         e   ON e.id    = em.escala_id
  JOIN public.ministerios     min ON min.id  = em.ministerio_id
  JOIN public.membros         ms  ON ms.id   = s.solicitante_id
  LEFT JOIN public.membros    mv    ON mv.id    = s.substituto_id
  LEFT JOIN public.membros    msugg ON msugg.id = s.substituto_sugerido_id
  LEFT JOIN public.membros    ma    ON ma.id    = s.aprovado_por
  WHERE s.paroquia_id = v_paroquia_id
    AND (p_status IS NULL OR s.status = p_status)
    AND NOT (
      s.status IN ('solicitada', 'com_voluntario')
      AND e.data < CURRENT_DATE
    )
  ORDER BY
    CASE s.status
      WHEN 'com_voluntario' THEN 1
      WHEN 'solicitada'     THEN 2
      WHEN 'aprovada'       THEN 3
      WHEN 'rejeitada'      THEN 4
      WHEN 'cancelada'      THEN 5
    END,
    e.data ASC,
    s.created_at DESC
  LIMIT 200;
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_get_substituicoes(TEXT) TO authenticated;

-- ── 7. portal_membro_get_escalas_publicadas (base: 238) + substituição da vaga ─

CREATE OR REPLACE FUNCTION public.portal_membro_get_escalas_publicadas()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_auth_id     UUID := auth.uid();
  v_membro_id   UUID;
  v_paroquia_id UUID;
  v_horas_antes INTEGER;
  v_result      JSONB;
BEGIN
  IF v_auth_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT id, paroquia_id INTO v_membro_id, v_paroquia_id
  FROM public.membros
  WHERE (auth_user_id = v_auth_id
         OR LOWER(TRIM(COALESCE(email, ''))) = LOWER(TRIM(COALESCE(auth.email(), ''))))
    AND ativo = true
  LIMIT 1;

  IF v_membro_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  -- Prazo mínimo para recusa (padrão: 48h)
  SELECT COALESCE(pce.substituicao_horas_antes, 48)
  INTO v_horas_antes
  FROM public.paroquia_config_escalas pce
  WHERE pce.paroquia_id = v_paroquia_id;

  IF v_horas_antes IS NULL THEN v_horas_antes := 48; END IF;

  SELECT COALESCE(jsonb_agg(esc ORDER BY esc->>'data', esc->>'hora_inicio'), '[]'::JSONB)
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'id',           e.id,
      'titulo',       e.titulo,
      'data',         e.data,
      'hora_inicio',  e.hora_inicio,
      'hora_fim',     e.hora_fim,
      'local',        e.local,
      'solene',       e.solene,
      'tem_adoracao', e.tem_adoracao,
      'observacoes',  e.observacoes,
      'escala_membros', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id',                   em.id,
          'status',               em.status,
          'justificativa',        em.justificativa,
          'recusado_em',          em.recusado_em,
          'prazo_recusa_horas',   v_horas_antes,
          'prazo_recusa_expirado',
            (
              EXTRACT(EPOCH FROM (
                (e2.data::TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')
                + COALESCE(e2.hora_inicio, '00:00:00'::TIME)
                - clock_timestamp()
              )) / 3600.0
            ) <= v_horas_antes,
          'substituicao_status',  sa.status,
          'substituto_indicado_nome', sa.substituto_nome,
          'membro_id',            em.membro_id,
          'ministerio_id',        em.ministerio_id,
          'membros',              jsonb_build_object('nome', m.nome),
          'ministerios',          jsonb_build_object(
                                    'nome',      mn.nome,
                                    'cor',       mn.cor,
                                    'categoria', mn.categoria
                                  )
        ))
        FROM public.escala_membros em
        JOIN public.membros m       ON m.id  = em.membro_id
        JOIN public.ministerios mn  ON mn.id = em.ministerio_id
        JOIN public.escalas e2      ON e2.id = em.escala_id
        -- Substituição em andamento desta vaga (detalhes só para o próprio membro)
        LEFT JOIN LATERAL (
          SELECT s.status, ms.nome AS substituto_nome
          FROM public.substituicoes s
          LEFT JOIN public.membros ms ON ms.id = s.substituto_id
          WHERE s.escala_membro_id = em.id
            AND em.membro_id = v_membro_id
            AND s.status IN ('solicitada', 'com_voluntario')
          ORDER BY s.created_at DESC
          LIMIT 1
        ) sa ON true
        WHERE em.escala_id = e.id
          AND em.ativo = true
      ), '[]'::JSONB)
    ) AS esc
    FROM public.escalas e
    WHERE e.paroquia_id = v_paroquia_id
      AND e.status = 'publicada'
    ORDER BY e.data ASC, e.hora_inicio ASC NULLS FIRST
  ) sub;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.portal_membro_get_escalas_publicadas() TO authenticated;

NOTIFY pgrst, 'reload schema';
