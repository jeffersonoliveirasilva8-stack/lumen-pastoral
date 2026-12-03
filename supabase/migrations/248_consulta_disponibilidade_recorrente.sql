-- Migration 248 — Consulta de disponibilidade RECORRENTE (sem data final)
--
-- Para celebrações diárias sem término (ex.: missa das 6h, seg a sáb), a
-- consulta pode ser "recorrente": em vez de datas, vale a semana de referência
-- 01/01/2001 (seg) a 07/01/2001 (dom) e o membro responde por DIA DA SEMANA e
-- função, até a coordenação encerrar. Reaproveita as tabelas de datas e de
-- respostas da 246 (a "data" guarda o dia da semana de referência), então a
-- regra de resposta completa, concorrência e RLS continuam as mesmas.
--
-- Não altera escalas regulares, gerador, missas padrão nem disponibilidades
-- permanentes. Consultas já existentes ficam recorrente = false (inalteradas).
-- Idempotente. Depende da 246.

ALTER TABLE public.consultas_disponibilidade
  ADD COLUMN IF NOT EXISTS recorrente BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.coord_salvar_consulta(
  p_paroquia_id UUID,
  p_consulta_id UUID,
  p_dados       JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c        public.consultas_disponibilidade%ROWTYPE;
  v_id       UUID := p_consulta_id;
  v_titulo   TEXT := btrim(COALESCE(p_dados ->> 'titulo', ''));
  v_desc     TEXT := NULLIF(btrim(COALESCE(p_dados ->> 'descricao', '')), '');
  v_local    TEXT := NULLIF(btrim(COALESCE(p_dados ->> 'local', '')), '');
  v_prazo    TIMESTAMPTZ := NULLIF(p_dados ->> 'prazo_resposta', '')::timestamptz;
  v_publico  TEXT := COALESCE(NULLIF(p_dados ->> 'publico', ''), 'todos');
  v_tipo     UUID := NULLIF(p_dados ->> 'tipo_missa_id', '')::uuid;
  v_hini     TIME := NULLIF(p_dados ->> 'hora_inicio', '')::time;
  v_hfim     TIME := NULLIF(p_dados ->> 'hora_fim', '')::time;
  v_min      UUID[] := '{}';
  v_atu      UUID[] := '{}';
  v_datas    DATE[];
  v_n        INT;
  v_rec      BOOLEAN := COALESCE(NULLIF(p_dados ->> 'recorrente', '')::boolean, false);
BEGIN
  IF NOT public._consulta_gestor(p_paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  IF char_length(v_titulo) < 3 OR char_length(v_titulo) > 120 THEN
    RAISE EXCEPTION 'Informe um título de 3 a 120 caracteres';
  END IF;
  IF v_prazo IS NULL THEN
    RAISE EXCEPTION 'Informe o prazo de resposta';
  END IF;

  IF p_consulta_id IS NOT NULL THEN
    SELECT * INTO v_c FROM public.consultas_disponibilidade
    WHERE id = p_consulta_id AND paroquia_id = p_paroquia_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
    IF v_c.status = 'encerrada' THEN
      RAISE EXCEPTION 'Consulta encerrada não pode ser editada';
    END IF;
    IF v_c.status = 'aberta' THEN
      -- Depois de publicada, o prazo anunciado só pode ser prorrogado, nunca
      -- encurtado. A tela trabalha em minutos: o mesmo minuto mantém o valor
      -- original (com segundos) em vez de encurtá-lo.
      IF date_trunc('minute', v_prazo) = date_trunc('minute', v_c.prazo_resposta) THEN
        v_prazo := v_c.prazo_resposta;
      ELSIF v_prazo < v_c.prazo_resposta THEN
        RAISE EXCEPTION 'Depois de publicada, o prazo só pode ser prorrogado, nunca reduzido';
      END IF;
      IF v_prazo <= now() THEN
        RAISE EXCEPTION 'O novo prazo precisa estar no futuro';
      END IF;
      UPDATE public.consultas_disponibilidade
         SET titulo = v_titulo, descricao = v_desc, local = v_local,
             prazo_resposta = v_prazo, updated_at = now()
       WHERE id = p_consulta_id;
      RETURN jsonb_build_object('ok', true, 'id', p_consulta_id, 'parcial', true);
    END IF;
  END IF;

  -- Rascunho / nova: validações completas
  IF v_hini IS NULL THEN RAISE EXCEPTION 'Informe o horário da celebração'; END IF;
  IF v_hfim IS NOT NULL AND v_hfim <= v_hini THEN
    RAISE EXCEPTION 'O horário final deve ser depois do inicial';
  END IF;
  IF v_publico NOT IN ('todos', 'grupos') THEN RAISE EXCEPTION 'Público inválido'; END IF;

  IF v_tipo IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.tipos_missa WHERE id = v_tipo AND paroquia_id = p_paroquia_id
  ) THEN
    RAISE EXCEPTION 'Tipo de missa inválido para esta paróquia';
  END IF;

  IF jsonb_typeof(p_dados -> 'datas') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Informe ao menos uma data';
  END IF;
  SELECT array_agg(DISTINCT d::date ORDER BY d::date) INTO v_datas
  FROM jsonb_array_elements_text(p_dados -> 'datas') AS d;
  IF v_datas IS NULL OR cardinality(v_datas) = 0 THEN
    RAISE EXCEPTION 'Informe ao menos uma data';
  END IF;
  IF v_rec THEN
    -- Recorrente (sem data final): as "datas" são a semana de referência
    -- 01/01/2001 (segunda) a 07/01/2001 (domingo); cada uma representa um dia
    -- da semana que se repete até a coordenação encerrar a consulta.
    IF EXISTS (SELECT 1 FROM unnest(v_datas) d WHERE d < DATE '2001-01-01' OR d > DATE '2001-01-07') THEN
      RAISE EXCEPTION 'Na consulta sem data final, use apenas dias da semana';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM unnest(v_datas) d WHERE d < DATE '2002-01-01') THEN
      RAISE EXCEPTION 'Data inválida';
    END IF;
    IF cardinality(v_datas) > 62 THEN
      RAISE EXCEPTION 'No máximo 62 datas por consulta';
    END IF;
  END IF;

  IF jsonb_typeof(p_dados -> 'funcoes') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_dados -> 'funcoes') = 0 THEN
    RAISE EXCEPTION 'Informe ao menos uma função necessária';
  END IF;
  IF jsonb_array_length(p_dados -> 'funcoes') > 20 THEN
    RAISE EXCEPTION 'No máximo 20 funções por consulta';
  END IF;
  SELECT count(DISTINCT (f ->> 'ministerio_id')::uuid) INTO v_n
  FROM jsonb_array_elements(p_dados -> 'funcoes') AS f
  JOIN public.ministerios mi
    ON mi.id = (f ->> 'ministerio_id')::uuid AND mi.paroquia_id = p_paroquia_id AND mi.ativo = true;
  IF v_n <> (SELECT count(DISTINCT f ->> 'ministerio_id') FROM jsonb_array_elements(p_dados -> 'funcoes') AS f) THEN
    RAISE EXCEPTION 'Função inválida ou de outra paróquia';
  END IF;

  IF v_publico = 'grupos' THEN
    IF jsonb_typeof(p_dados -> 'filtro_ministerio_ids') = 'array' THEN
      SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}') INTO v_min
      FROM jsonb_array_elements_text(p_dados -> 'filtro_ministerio_ids') AS x;
    END IF;
    IF jsonb_typeof(p_dados -> 'filtro_atuacao_ids') = 'array' THEN
      SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}') INTO v_atu
      FROM jsonb_array_elements_text(p_dados -> 'filtro_atuacao_ids') AS x;
    END IF;
    IF cardinality(v_min) = 0 AND cardinality(v_atu) = 0 THEN
      RAISE EXCEPTION 'Selecione ao menos uma Função ou Atuação para o público';
    END IF;
    IF (SELECT count(*) FROM public.ministerios
         WHERE id = ANY (v_min) AND paroquia_id = p_paroquia_id AND ativo) <> cardinality(v_min) THEN
      RAISE EXCEPTION 'Função do filtro inválida ou de outra paróquia';
    END IF;
    IF (SELECT count(*) FROM public.atuacoes_pastorais
         WHERE id = ANY (v_atu) AND paroquia_id = p_paroquia_id AND ativo) <> cardinality(v_atu) THEN
      RAISE EXCEPTION 'Atuação do filtro inválida ou de outra paróquia';
    END IF;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.consultas_disponibilidade
      (paroquia_id, titulo, descricao, tipo_missa_id, hora_inicio, hora_fim, local,
       prazo_resposta, publico, filtro_ministerio_ids, filtro_atuacao_ids, criado_por, recorrente)
    VALUES
      (p_paroquia_id, v_titulo, v_desc, v_tipo, v_hini, v_hfim, v_local,
       v_prazo, v_publico, v_min, v_atu, auth.uid(), v_rec)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.consultas_disponibilidade
       SET titulo = v_titulo, descricao = v_desc, tipo_missa_id = v_tipo,
           hora_inicio = v_hini, hora_fim = v_hfim, local = v_local,
           prazo_resposta = v_prazo, publico = v_publico,
           filtro_ministerio_ids = v_min, filtro_atuacao_ids = v_atu, recorrente = v_rec, updated_at = now()
     WHERE id = v_id;
    DELETE FROM public.consulta_disponibilidade_datas   WHERE consulta_id = v_id;
    DELETE FROM public.consulta_disponibilidade_funcoes WHERE consulta_id = v_id;
  END IF;

  INSERT INTO public.consulta_disponibilidade_datas (consulta_id, data)
  SELECT v_id, unnest(v_datas);

  INSERT INTO public.consulta_disponibilidade_funcoes (consulta_id, ministerio_id, quantidade)
  SELECT v_id, (f ->> 'ministerio_id')::uuid,
         GREATEST(1, LEAST(20, COALESCE(NULLIF(f ->> 'quantidade', '')::int, 1)))
  FROM jsonb_array_elements(p_dados -> 'funcoes') AS f
  ON CONFLICT (consulta_id, ministerio_id) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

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

  RETURN jsonb_build_object('ok', true, 'id', v_c.id, 'destinatarios', v_total);
END;
$$;

CREATE OR REPLACE FUNCTION public.coord_listar_consultas(p_paroquia_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public._consulta_gestor(p_paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', c.id, 'titulo', c.titulo, 'status', c.status,
      'aceita_respostas', (c.status = 'aberta' AND c.prazo_resposta >= now()),
      'prazo_resposta', c.prazo_resposta, 'hora_inicio', c.hora_inicio,
      'publico', c.publico, 'created_at', c.created_at, 'recorrente', c.recorrente,
      'primeira_data', (SELECT min(data) FROM public.consulta_disponibilidade_datas WHERE consulta_id = c.id),
      'ultima_data',   (SELECT max(data) FROM public.consulta_disponibilidade_datas WHERE consulta_id = c.id),
      'total_destinatarios', (SELECT count(*) FROM public.consulta_disponibilidade_destinatarios WHERE consulta_id = c.id),
      'total_responderam',   (SELECT count(*) FROM public.consulta_disponibilidade_destinatarios WHERE consulta_id = c.id AND respondido_em IS NOT NULL)
    ) ORDER BY c.created_at DESC)
    FROM public.consultas_disponibilidade c
    WHERE c.paroquia_id = p_paroquia_id
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.coord_get_painel_consulta(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.consultas_disponibilidade%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
  IF NOT public._consulta_gestor(v_c.paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;

  RETURN jsonb_build_object(
    'consulta', jsonb_build_object(
      'id', v_c.id, 'titulo', v_c.titulo, 'descricao', v_c.descricao, 'status', v_c.status,
      'aceita_respostas', (v_c.status = 'aberta' AND v_c.prazo_resposta >= now()),
      'tipo_missa_id', v_c.tipo_missa_id,
      'tipo_missa_nome', (SELECT nome FROM public.tipos_missa WHERE id = v_c.tipo_missa_id),
      'hora_inicio', v_c.hora_inicio, 'hora_fim', v_c.hora_fim, 'local', v_c.local,
      'prazo_resposta', v_c.prazo_resposta, 'publico', v_c.publico, 'recorrente', v_c.recorrente,
      'filtro_ministerio_ids', v_c.filtro_ministerio_ids,
      'filtro_atuacao_ids', v_c.filtro_atuacao_ids,
      'publicada_em', v_c.publicada_em, 'encerrada_em', v_c.encerrada_em),
    'datas', COALESCE((SELECT jsonb_agg(data ORDER BY data)
                        FROM public.consulta_disponibilidade_datas WHERE consulta_id = v_c.id), '[]'::jsonb),
    'funcoes', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'ministerio_id', f.ministerio_id, 'nome', mi.nome, 'quantidade', f.quantidade) ORDER BY mi.nome)
                FROM public.consulta_disponibilidade_funcoes f
                JOIN public.ministerios mi ON mi.id = f.ministerio_id
                WHERE f.consulta_id = v_c.id), '[]'::jsonb),
    'destinatarios', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'membro_id', d.membro_id, 'nome', m.nome, 'ministerio_ids', d.ministerio_ids,
                  'respondido_em', d.respondido_em, 'observacao', d.observacao) ORDER BY m.nome)
                FROM public.consulta_disponibilidade_destinatarios d
                JOIN public.membros m ON m.id = d.membro_id
                WHERE d.consulta_id = v_c.id), '[]'::jsonb),
    'respostas', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'membro_id', r.membro_id, 'data', r.data,
                  'ministerio_id', r.ministerio_id, 'disponivel', r.disponivel))
                FROM public.consulta_disponibilidade_respostas r
                WHERE r.consulta_id = v_c.id), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.membro_listar_consultas()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membro UUID := public._portal_membro_id();
BEGIN
  IF v_membro IS NULL THEN RAISE EXCEPTION 'Membro não identificado'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', c.id, 'titulo', c.titulo, 'descricao', c.descricao, 'status', c.status,
      'pode_responder', (c.status = 'aberta' AND c.prazo_resposta >= now()),
      'hora_inicio', c.hora_inicio, 'hora_fim', c.hora_fim, 'local', c.local,
      'tipo_missa_nome', (SELECT nome FROM public.tipos_missa WHERE id = c.tipo_missa_id),
      'prazo_resposta', c.prazo_resposta, 'recorrente', c.recorrente,
      'respondido_em', d.respondido_em, 'observacao', d.observacao,
      'datas', COALESCE((SELECT jsonb_agg(x.data ORDER BY x.data)
                          FROM public.consulta_disponibilidade_datas x WHERE x.consulta_id = c.id), '[]'::jsonb),
      'funcoes', COALESCE((SELECT jsonb_agg(jsonb_build_object('ministerio_id', f.ministerio_id, 'nome', mi.nome) ORDER BY mi.nome)
                            FROM public.consulta_disponibilidade_funcoes f
                            JOIN public.ministerios mi ON mi.id = f.ministerio_id
                           WHERE f.consulta_id = c.id AND f.ministerio_id = ANY (d.ministerio_ids)), '[]'::jsonb),
      'respostas', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                      'data', r.data, 'ministerio_id', r.ministerio_id, 'disponivel', r.disponivel))
                    FROM public.consulta_disponibilidade_respostas r
                   WHERE r.consulta_id = c.id AND r.membro_id = v_membro), '[]'::jsonb)
    ) ORDER BY (c.status = 'aberta') DESC, c.prazo_resposta DESC)
    FROM public.consulta_disponibilidade_destinatarios d
    JOIN public.consultas_disponibilidade c ON c.id = d.consulta_id
    WHERE d.membro_id = v_membro
      AND c.status IN ('aberta', 'encerrada')
      AND (c.status = 'aberta' OR c.encerrada_em > now() - interval '30 days')
  ), '[]'::jsonb);
END;
$$;
