-- Migration 246 — Consultas extraordinárias de disponibilidade
--
-- Ferramenta pontual de levantamento: a coordenação consulta quem consegue
-- servir numa celebração específica (ex.: nova missa às 6h) ANTES de montar a
-- escala. É independente das escalas regulares:
--   • não altera missas_padrao, o gerador de escalas nem as regras de montagem;
--   • não lê nem grava indisponibilidades, restrições ou qualquer
--     disponibilidade permanente do membro;
--   • a coordenação decide, manualmente, como usar as respostas.
--
-- Fluxo: rascunho → publicada (status 'aberta': congela a lista de
-- destinatários e notifica no portal) → encerrada (manual) ou prazo vencido
-- (respostas bloqueadas na hora, sem depender de cron).
--
-- Resposta do membro: UMA por data e por função que ele exerce
-- (consulta_disponibilidade_respostas), para a coordenação saber em qual
-- função cada um pode servir (ex.: acólito e cerimoniário).
--
-- Segurança (RLS + RPCs SECURITY DEFINER):
--   • Nenhum usuário (nem coordenação) grava direto nas tabelas: toda escrita
--     passa pelas RPCs, que validam perfil, status e prazo.
--   • Coordenação = mesmos perfis do menu Comunicados: user_roles
--     coordenador, admin_paroquial ou super_admin na paróquia.
--   • Membro só enxerga as consultas que foram enviadas a ele e só as próprias
--     respostas; só responde enquanto a consulta está aberta e dentro do prazo.
--
-- Substitui a primeira versão desta migration (formulário permanente de
-- disponibilidade), que nunca foi aplicada em produção.
-- Idempotente.

-- ── 1. Tabelas ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.consultas_disponibilidade (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paroquia_id           UUID NOT NULL REFERENCES public.paroquias(id) ON DELETE CASCADE,
  titulo                TEXT NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 120),
  descricao             TEXT CHECK (descricao IS NULL OR char_length(descricao) <= 1000),
  tipo_missa_id         UUID REFERENCES public.tipos_missa(id) ON DELETE SET NULL,
  hora_inicio           TIME NOT NULL,
  hora_fim              TIME,
  local                 TEXT,
  prazo_resposta        TIMESTAMPTZ NOT NULL,
  publico               TEXT NOT NULL DEFAULT 'todos' CHECK (publico IN ('todos', 'grupos')),
  -- Filtros quando publico = 'grupos'. Dentro de cada filtro vale "qualquer um";
  -- entre Função e Atuação vale "ambos" (quando os dois estão preenchidos).
  filtro_ministerio_ids UUID[] NOT NULL DEFAULT '{}',
  filtro_atuacao_ids    UUID[] NOT NULL DEFAULT '{}',
  status                TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'aberta', 'encerrada')),
  publicada_em          TIMESTAMPTZ,
  encerrada_em          TIMESTAMPTZ,
  criado_por            UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT consulta_disp_hora_ok CHECK (hora_fim IS NULL OR hora_fim > hora_inicio)
);
CREATE INDEX IF NOT EXISTS consulta_disp_paroquia_idx
  ON public.consultas_disponibilidade (paroquia_id, status, created_at DESC);

-- Datas explícitas da consulta (período, dias da semana, datas avulsas e
-- exclusões já resolvidos pela tela em uma lista de datas).
CREATE TABLE IF NOT EXISTS public.consulta_disponibilidade_datas (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consulta_id UUID NOT NULL REFERENCES public.consultas_disponibilidade(id) ON DELETE CASCADE,
  data        DATE NOT NULL,
  UNIQUE (consulta_id, data)
);

CREATE TABLE IF NOT EXISTS public.consulta_disponibilidade_funcoes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consulta_id   UUID NOT NULL REFERENCES public.consultas_disponibilidade(id) ON DELETE CASCADE,
  ministerio_id UUID NOT NULL REFERENCES public.ministerios(id) ON DELETE CASCADE,
  quantidade    SMALLINT NOT NULL DEFAULT 1 CHECK (quantidade BETWEEN 1 AND 20),
  UNIQUE (consulta_id, ministerio_id)
);

-- Lista de destinatários CONGELADA na publicação.
-- ministerio_ids = funções da consulta que o membro exercia na publicação.
CREATE TABLE IF NOT EXISTS public.consulta_disponibilidade_destinatarios (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consulta_id   UUID NOT NULL REFERENCES public.consultas_disponibilidade(id) ON DELETE CASCADE,
  membro_id     UUID NOT NULL REFERENCES public.membros(id) ON DELETE CASCADE,
  ministerio_ids UUID[] NOT NULL DEFAULT '{}',
  notificado_em TIMESTAMPTZ,
  respondido_em TIMESTAMPTZ,
  observacao    TEXT CHECK (observacao IS NULL OR char_length(observacao) <= 300),
  UNIQUE (consulta_id, membro_id)
);
CREATE INDEX IF NOT EXISTS consulta_disp_dest_membro_idx
  ON public.consulta_disponibilidade_destinatarios (membro_id);

CREATE TABLE IF NOT EXISTS public.consulta_disponibilidade_respostas (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consulta_id   UUID NOT NULL REFERENCES public.consultas_disponibilidade(id) ON DELETE CASCADE,
  membro_id     UUID NOT NULL REFERENCES public.membros(id) ON DELETE CASCADE,
  data          DATE NOT NULL,
  ministerio_id UUID NOT NULL REFERENCES public.ministerios(id) ON DELETE CASCADE,
  disponivel    BOOLEAN NOT NULL,
  respondido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (consulta_id, membro_id, data, ministerio_id)
);
CREATE INDEX IF NOT EXISTS consulta_disp_resp_consulta_idx
  ON public.consulta_disponibilidade_respostas (consulta_id, data, ministerio_id);

-- ── 2. Helpers de permissão ─────────────────────────────────────────────────
-- Mesmos perfis que o menu/tela de Comunicados.
CREATE OR REPLACE FUNCTION public._consulta_gestor(p_paroquia_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.paroquia_id = p_paroquia_id
      AND ur.role::text IN ('coordenador', 'admin_paroquial', 'super_admin')
  )
$$;

-- O membro autenticado é destinatário (lista congelada) de uma consulta já publicada?
CREATE OR REPLACE FUNCTION public._consulta_destinatario(p_consulta_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.consulta_disponibilidade_destinatarios d
    JOIN public.consultas_disponibilidade c ON c.id = d.consulta_id
    WHERE d.consulta_id = p_consulta_id
      AND d.membro_id = public._portal_membro_id()
      AND c.status <> 'rascunho'
  )
$$;

-- Quem recebe a consulta: membros ativos com conta ativada que exercem ao menos
-- uma das funções consultadas (senão não teriam o que responder) e, se o
-- público for "grupos", que também passam nos filtros de Função e Atuação.
-- Uso interno (chamada pelas RPCs); não exposta a anon/authenticated.
CREATE OR REPLACE FUNCTION public._consulta_resolver_destinatarios(
  p_paroquia_id UUID,
  p_funcoes     UUID[],
  p_publico     TEXT,
  p_min         UUID[],
  p_atu         UUID[]
)
RETURNS TABLE (membro_id UUID, ministerio_ids UUID[])
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.id, array_agg(DISTINCT mm.ministerio_id)
  FROM public.membros m
  JOIN public.membro_ministerios mm
    ON mm.membro_id = m.id
   AND mm.ministerio_id = ANY (p_funcoes)
   AND COALESCE((to_jsonb(mm) ->> 'ativo')::boolean, true)
  WHERE m.paroquia_id = p_paroquia_id
    AND m.ativo = true
    AND m.conta_ativada = true
    AND (
      p_publico = 'todos'
      OR (
        (cardinality(COALESCE(p_min, '{}')) = 0 OR EXISTS (
          SELECT 1 FROM public.membro_ministerios x
          WHERE x.membro_id = m.id
            AND x.ministerio_id = ANY (p_min)
            AND COALESCE((to_jsonb(x) ->> 'ativo')::boolean, true)
        ))
        AND (cardinality(COALESCE(p_atu, '{}')) = 0 OR EXISTS (
          SELECT 1 FROM public.membro_atuacoes ma
          WHERE ma.membro_id = m.id AND ma.atuacao_id = ANY (p_atu)
        ))
      )
    )
  GROUP BY m.id
$$;

REVOKE ALL ON FUNCTION public._consulta_resolver_destinatarios(UUID, UUID[], TEXT, UUID[], UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._consulta_gestor(UUID)       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._consulta_destinatario(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._consulta_gestor(UUID)       TO authenticated;
GRANT EXECUTE ON FUNCTION public._consulta_destinatario(UUID) TO authenticated;

-- ── 3. RLS: só leitura; escrita exclusivamente pelas RPCs ───────────────────
ALTER TABLE public.consultas_disponibilidade                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consulta_disponibilidade_datas           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consulta_disponibilidade_funcoes         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consulta_disponibilidade_destinatarios   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consulta_disponibilidade_respostas       ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "consulta_sel"        ON public.consultas_disponibilidade;
DROP POLICY IF EXISTS "consulta_datas_sel"  ON public.consulta_disponibilidade_datas;
DROP POLICY IF EXISTS "consulta_func_sel"   ON public.consulta_disponibilidade_funcoes;
DROP POLICY IF EXISTS "consulta_dest_sel"   ON public.consulta_disponibilidade_destinatarios;
DROP POLICY IF EXISTS "consulta_resp_sel"   ON public.consulta_disponibilidade_respostas;

CREATE POLICY "consulta_sel" ON public.consultas_disponibilidade
  FOR SELECT TO authenticated
  USING (public._consulta_gestor(paroquia_id) OR public._consulta_destinatario(id));

CREATE POLICY "consulta_datas_sel" ON public.consulta_disponibilidade_datas
  FOR SELECT TO authenticated
  USING (
    public._consulta_destinatario(consulta_id)
    OR EXISTS (SELECT 1 FROM public.consultas_disponibilidade c
               WHERE c.id = consulta_id AND public._consulta_gestor(c.paroquia_id))
  );

CREATE POLICY "consulta_func_sel" ON public.consulta_disponibilidade_funcoes
  FOR SELECT TO authenticated
  USING (
    public._consulta_destinatario(consulta_id)
    OR EXISTS (SELECT 1 FROM public.consultas_disponibilidade c
               WHERE c.id = consulta_id AND public._consulta_gestor(c.paroquia_id))
  );

-- Destinatários e respostas: o membro vê apenas as próprias linhas.
CREATE POLICY "consulta_dest_sel" ON public.consulta_disponibilidade_destinatarios
  FOR SELECT TO authenticated
  USING (
    membro_id = public._portal_membro_id()
    OR EXISTS (SELECT 1 FROM public.consultas_disponibilidade c
               WHERE c.id = consulta_id AND public._consulta_gestor(c.paroquia_id))
  );

CREATE POLICY "consulta_resp_sel" ON public.consulta_disponibilidade_respostas
  FOR SELECT TO authenticated
  USING (
    membro_id = public._portal_membro_id()
    OR EXISTS (SELECT 1 FROM public.consultas_disponibilidade c
               WHERE c.id = consulta_id AND public._consulta_gestor(c.paroquia_id))
  );

-- Sem policy de INSERT/UPDATE/DELETE e sem privilégio de escrita para ninguém.
REVOKE ALL ON public.consultas_disponibilidade              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.consulta_disponibilidade_datas         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.consulta_disponibilidade_funcoes       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.consulta_disponibilidade_destinatarios FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.consulta_disponibilidade_respostas     FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.consultas_disponibilidade              TO authenticated;
GRANT SELECT ON public.consulta_disponibilidade_datas         TO authenticated;
GRANT SELECT ON public.consulta_disponibilidade_funcoes       TO authenticated;
GRANT SELECT ON public.consulta_disponibilidade_destinatarios TO authenticated;
GRANT SELECT ON public.consulta_disponibilidade_respostas     TO authenticated;

-- ── 4. RPCs da coordenação ──────────────────────────────────────────────────

-- Cria ou edita uma consulta.
--   p_consulta_id NULL → cria rascunho.
--   rascunho  → edita tudo (datas, funções, público, filtros).
--   aberta    → só título, descrição, local e prazo (só prorrogar, nunca reduzir). O resto fica
--               travado para não invalidar respostas já dadas.
--   encerrada → não edita.
-- p_dados: { titulo, descricao, tipo_missa_id, hora_inicio, hora_fim, local,
--            prazo_resposta, publico, filtro_ministerio_ids[], filtro_atuacao_ids[],
--            datas["YYYY-MM-DD"...], funcoes[{ministerio_id, quantidade}] }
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
  IF cardinality(v_datas) > 62 THEN
    RAISE EXCEPTION 'No máximo 62 datas por consulta';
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
       prazo_resposta, publico, filtro_ministerio_ids, filtro_atuacao_ids, criado_por)
    VALUES
      (p_paroquia_id, v_titulo, v_desc, v_tipo, v_hini, v_hfim, v_local,
       v_prazo, v_publico, v_min, v_atu, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.consultas_disponibilidade
       SET titulo = v_titulo, descricao = v_desc, tipo_missa_id = v_tipo,
           hora_inicio = v_hini, hora_fim = v_hfim, local = v_local,
           prazo_resposta = v_prazo, publico = v_publico,
           filtro_ministerio_ids = v_min, filtro_atuacao_ids = v_atu, updated_at = now()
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

-- Quantos membros receberiam a consulta (prévia antes de publicar).
CREATE OR REPLACE FUNCTION public.coord_previa_destinatarios(
  p_paroquia_id UUID,
  p_funcoes     UUID[],
  p_publico     TEXT,
  p_min         UUID[] DEFAULT '{}',
  p_atu         UUID[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public._consulta_gestor(p_paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  RETURN jsonb_build_object('total', (
    SELECT count(*) FROM public._consulta_resolver_destinatarios(
      p_paroquia_id, COALESCE(p_funcoes, '{}'), COALESCE(p_publico, 'todos'),
      COALESCE(p_min, '{}'), COALESCE(p_atu, '{}'))
  ));
END;
$$;

-- Publica: congela os destinatários e notifica no portal.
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
  IF NOT EXISTS (SELECT 1 FROM public.consulta_disponibilidade_datas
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

-- Encerra manualmente: bloqueia novas respostas imediatamente.
CREATE OR REPLACE FUNCTION public.coord_encerrar_consulta(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.consultas_disponibilidade%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
  IF NOT public._consulta_gestor(v_c.paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  IF v_c.status <> 'aberta' THEN
    RAISE EXCEPTION 'Só é possível encerrar uma consulta aberta';
  END IF;
  UPDATE public.consultas_disponibilidade
     SET status = 'encerrada', encerrada_em = now(), updated_at = now()
   WHERE id = v_c.id;
  RETURN jsonb_build_object('ok', true, 'id', v_c.id);
END;
$$;

-- Exclui apenas rascunhos.
CREATE OR REPLACE FUNCTION public.coord_excluir_consulta(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.consultas_disponibilidade%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;
  IF NOT public._consulta_gestor(v_c.paroquia_id) THEN
    RAISE EXCEPTION 'Sem permissão para gerenciar consultas de disponibilidade';
  END IF;
  IF v_c.status <> 'rascunho' THEN
    RAISE EXCEPTION 'Só rascunhos podem ser excluídos. Encerre a consulta em vez de excluir';
  END IF;
  DELETE FROM public.consultas_disponibilidade WHERE id = v_c.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Lista da coordenação, com contadores.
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
      'publico', c.publico, 'created_at', c.created_at,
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

-- Painel de uma consulta: tudo o que a coordenação precisa para montar a escala.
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
      'prazo_resposta', v_c.prazo_resposta, 'publico', v_c.publico,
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

-- ── 5. RPCs do membro ───────────────────────────────────────────────────────

-- Consultas enviadas ao membro (abertas e encerradas nos últimos 30 dias),
-- com apenas as funções que ele exerce e apenas as respostas dele.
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
      'prazo_resposta', c.prazo_resposta,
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

-- Responde (ou refaz a resposta, enquanto aberta e no prazo).
-- p_respostas: [{ data, ministerio_id, disponivel }] — precisa cobrir TODAS as
-- combinações data × função do membro, para a coordenação distinguir "não
-- posso" de "não respondeu".
CREATE OR REPLACE FUNCTION public.membro_responder_consulta(
  p_consulta_id UUID,
  p_respostas   JSONB,
  p_observacao  TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membro  UUID := public._portal_membro_id();
  v_c       public.consultas_disponibilidade%ROWTYPE;
  v_dest    public.consulta_disponibilidade_destinatarios%ROWTYPE;
  v_obs     TEXT := NULLIF(btrim(COALESCE(p_observacao, '')), '');
  v_esperado INT;
  v_recebido INT;
  v_validas  INT;
BEGIN
  IF v_membro IS NULL THEN RAISE EXCEPTION 'Membro não identificado'; END IF;
  IF jsonb_typeof(p_respostas) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Formato de resposta inválido';
  END IF;
  IF jsonb_array_length(p_respostas) > 62 * 20 THEN
    RAISE EXCEPTION 'Resposta grande demais';
  END IF;
  IF v_obs IS NOT NULL AND char_length(v_obs) > 300 THEN
    RAISE EXCEPTION 'A observação pode ter no máximo 300 caracteres';
  END IF;

  -- Trava a consulta: um encerramento concorrente espera esta resposta terminar,
  -- e uma resposta depois do encerramento é recusada.
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consulta não encontrada'; END IF;

  SELECT * INTO v_dest FROM public.consulta_disponibilidade_destinatarios
  WHERE consulta_id = p_consulta_id AND membro_id = v_membro;
  IF NOT FOUND OR v_c.status = 'rascunho' THEN
    RAISE EXCEPTION 'Esta consulta não foi enviada para você';
  END IF;
  IF v_c.status <> 'aberta' THEN
    RAISE EXCEPTION 'Esta consulta foi encerrada';
  END IF;
  IF v_c.prazo_resposta < now() THEN
    RAISE EXCEPTION 'O prazo de resposta desta consulta terminou';
  END IF;

  SELECT count(*) INTO v_esperado
  FROM public.consulta_disponibilidade_datas dt
  CROSS JOIN LATERAL unnest(v_dest.ministerio_ids) AS fu(ministerio_id)
  WHERE dt.consulta_id = p_consulta_id;

  SELECT count(*), count(DISTINCT ((r ->> 'data') || '|' || (r ->> 'ministerio_id')))
    INTO v_recebido, v_validas
  FROM jsonb_array_elements(p_respostas) AS r
  WHERE jsonb_typeof(r -> 'disponivel') = 'boolean'
    AND EXISTS (SELECT 1 FROM public.consulta_disponibilidade_datas dt
                 WHERE dt.consulta_id = p_consulta_id AND dt.data = (r ->> 'data')::date)
    AND (r ->> 'ministerio_id')::uuid = ANY (v_dest.ministerio_ids);

  IF v_recebido <> jsonb_array_length(p_respostas) OR v_validas <> v_recebido THEN
    RAISE EXCEPTION 'Resposta com data ou função que não pertence a esta consulta';
  END IF;
  IF v_validas <> v_esperado THEN
    RAISE EXCEPTION 'Responda todas as datas e funções (sim ou não) antes de enviar';
  END IF;

  DELETE FROM public.consulta_disponibilidade_respostas
   WHERE consulta_id = p_consulta_id AND membro_id = v_membro;

  INSERT INTO public.consulta_disponibilidade_respostas
    (consulta_id, membro_id, data, ministerio_id, disponivel)
  SELECT p_consulta_id, v_membro, (r ->> 'data')::date, (r ->> 'ministerio_id')::uuid,
         (r ->> 'disponivel')::boolean
  FROM jsonb_array_elements(p_respostas) AS r;

  UPDATE public.consulta_disponibilidade_destinatarios
     SET respondido_em = now(), observacao = v_obs
   WHERE consulta_id = p_consulta_id AND membro_id = v_membro;

  RETURN jsonb_build_object('ok', true, 'total', v_validas);
END;
$$;

-- ── 6. Permissões de execução ───────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.coord_salvar_consulta(UUID, UUID, JSONB)                    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_previa_destinatarios(UUID, UUID[], TEXT, UUID[], UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_publicar_consulta(UUID)                                FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_encerrar_consulta(UUID)                                FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_excluir_consulta(UUID)                                 FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_listar_consultas(UUID)                                 FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_get_painel_consulta(UUID)                              FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.membro_listar_consultas()                                    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.membro_responder_consulta(UUID, JSONB, TEXT)                 FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coord_salvar_consulta(UUID, UUID, JSONB)                    TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_previa_destinatarios(UUID, UUID[], TEXT, UUID[], UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_publicar_consulta(UUID)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_encerrar_consulta(UUID)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_excluir_consulta(UUID)                                 TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_listar_consultas(UUID)                                 TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_get_painel_consulta(UUID)                              TO authenticated;
GRANT EXECUTE ON FUNCTION public.membro_listar_consultas()                                    TO authenticated;
GRANT EXECUTE ON FUNCTION public.membro_responder_consulta(UUID, JSONB, TEXT)                 TO authenticated;

NOTIFY pgrst, 'reload schema';
