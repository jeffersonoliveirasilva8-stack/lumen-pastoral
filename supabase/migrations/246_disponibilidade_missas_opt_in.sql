-- Migration 246 — Disponibilidade declarada pelo membro (missas "opt-in")
--
-- Contexto: a paróquia passou a ter missa às 6h, de segunda a sábado. Nessa
--   missa só deve ser escalado quem disse que consegue servir naquele dia.
--   Hoje o motor considera todo membro apto, a menos que ele tenha uma
--   restrição (membro_missa_restricoes) ou uma indisponibilidade. Para a missa
--   das 6h a lógica precisa ser a inversa: ninguém é apto até declarar.
--
-- O que esta migration cria:
--   1. missas_padrao.exige_disponibilidade (boolean, padrão false). Quando true,
--      a missa padrão aparece no formulário de disponibilidade do portal do
--      membro e o gerador de escalas só considera quem declarou disponibilidade
--      válida para a data da celebração.
--   2. Tabela membro_disponibilidades_missa: um registro por membro x missa
--      padrão, com a vigência da resposta:
--        • vigencia = 'ferias'  → vale só entre data_inicio e data_fim
--          (ex.: estudante que só consegue às 6h nas férias);
--        • vigencia = 'sem_fim' → vale a partir de data_inicio, sem data de
--          término, até o membro alterar.
--   3. RPCs do portal do membro:
--        • membro_get_form_disponibilidade()       → missas opt-in + respostas
--        • membro_salvar_disponibilidades_missa(j) → substitui as respostas
--      e RPC de coordenação:
--        • coord_get_disponibilidades_missa(p_paroquia_id)
--   4. RLS: membro lê as próprias respostas; admin/coordenação da paróquia lê
--      e edita todas.
--
-- Idempotente (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).
-- O cadastro das missas das 6h em si fica na migration 247 (dados).

-- ── 1. Flag na missa padrão ─────────────────────────────────────────────────
ALTER TABLE public.missas_padrao
  ADD COLUMN IF NOT EXISTS exige_disponibilidade BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.missas_padrao.exige_disponibilidade IS
  'Missa opt-in: só entram na escala membros que declararam disponibilidade válida (membro_disponibilidades_missa) para a data.';

-- ── 2. Respostas dos membros ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.membro_disponibilidades_missa (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paroquia_id      UUID NOT NULL REFERENCES public.paroquias(id)     ON DELETE CASCADE,
  membro_id        UUID NOT NULL REFERENCES public.membros(id)       ON DELETE CASCADE,
  missa_padrao_id  UUID NOT NULL REFERENCES public.missas_padrao(id) ON DELETE CASCADE,
  vigencia         TEXT NOT NULL CHECK (vigencia IN ('ferias', 'sem_fim')),
  data_inicio      DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Sao_Paulo')::date),
  data_fim         DATE,
  observacao       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT membro_disp_missa_vigencia_datas CHECK (
    (vigencia = 'sem_fim' AND data_fim IS NULL)
    OR (vigencia = 'ferias' AND data_fim IS NOT NULL AND data_fim >= data_inicio)
  ),
  CONSTRAINT membro_disp_missa_unica UNIQUE (membro_id, missa_padrao_id)
);

CREATE INDEX IF NOT EXISTS membro_disp_missa_paroquia_idx
  ON public.membro_disponibilidades_missa (paroquia_id, missa_padrao_id);

COMMENT ON TABLE public.membro_disponibilidades_missa IS
  'Dias (missas padrão opt-in) em que o membro declarou que consegue servir. vigencia=ferias exige data_fim; sem_fim vale até ser alterada.';

ALTER TABLE public.membro_disponibilidades_missa ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "disp_missa_membro_read"   ON public.membro_disponibilidades_missa;
DROP POLICY IF EXISTS "disp_missa_gestao_all"    ON public.membro_disponibilidades_missa;

-- Membro vê as próprias respostas (a escrita do membro passa pela RPC abaixo)
CREATE POLICY "disp_missa_membro_read" ON public.membro_disponibilidades_missa
  FOR SELECT TO authenticated
  USING (membro_id = public._portal_membro_id());

-- Admin / coordenação da paróquia: leitura e edição
CREATE POLICY "disp_missa_gestao_all" ON public.membro_disponibilidades_missa
  FOR ALL TO authenticated
  USING (
    paroquia_id = public.current_paroquia_id()
    OR public._portal_is_admin(paroquia_id)
    OR public.is_coordenador_da_paroquia(paroquia_id)
  )
  WITH CHECK (
    paroquia_id = public.current_paroquia_id()
    OR public._portal_is_admin(paroquia_id)
    OR public.is_coordenador_da_paroquia(paroquia_id)
  );

-- ── 3a. RPC: formulário do membro ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.membro_get_form_disponibilidade()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membro_id   UUID := public._portal_membro_id();
  v_paroquia_id UUID;
BEGIN
  IF v_membro_id IS NULL THEN
    RAISE EXCEPTION 'Membro não identificado';
  END IF;
  SELECT paroquia_id INTO v_paroquia_id FROM membros WHERE id = v_membro_id;

  RETURN jsonb_build_object(
    'missas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', mp.id, 'nome', mp.nome, 'dia_semana', mp.dia_semana,
               'hora_inicio', mp.hora_inicio, 'local', mp.local
             ) ORDER BY mp.hora_inicio, mp.dia_semana)
      FROM missas_padrao mp
      WHERE mp.paroquia_id = v_paroquia_id
        AND mp.ativo = true
        AND mp.exige_disponibilidade = true
    ), '[]'::jsonb),
    'respostas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'missa_padrao_id', d.missa_padrao_id, 'vigencia', d.vigencia,
               'data_inicio', d.data_inicio, 'data_fim', d.data_fim,
               'observacao', d.observacao, 'updated_at', d.updated_at
             ))
      FROM membro_disponibilidades_missa d
      WHERE d.membro_id = v_membro_id
    ), '[]'::jsonb)
  );
END;
$$;

-- ── 3b. RPC: salvar respostas do membro ─────────────────────────────────────
-- p_itens: [{ "missa_padrao_id": uuid, "vigencia": "ferias"|"sem_fim",
--             "data_inicio": "YYYY-MM-DD"?, "data_fim": "YYYY-MM-DD"?,
--             "observacao": text? }, ...]
-- Substitui TODAS as respostas do membro para as missas opt-in da paróquia:
-- missa que não vier na lista = membro não pode servir nela.
CREATE OR REPLACE FUNCTION public.membro_salvar_disponibilidades_missa(p_itens JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membro_id   UUID := public._portal_membro_id();
  v_paroquia_id UUID;
  v_hoje        DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_item        JSONB;
  v_missa_id    UUID;
  v_vigencia    TEXT;
  v_ini         DATE;
  v_fim         DATE;
  v_total       INT := 0;
BEGIN
  IF v_membro_id IS NULL THEN
    RAISE EXCEPTION 'Membro não identificado';
  END IF;
  IF p_itens IS NULL OR jsonb_typeof(p_itens) <> 'array' THEN
    RAISE EXCEPTION 'Formato inválido: esperado uma lista';
  END IF;
  SELECT paroquia_id INTO v_paroquia_id FROM membros WHERE id = v_membro_id;

  DELETE FROM membro_disponibilidades_missa d
  USING missas_padrao mp
  WHERE d.membro_id = v_membro_id
    AND mp.id = d.missa_padrao_id
    AND mp.exige_disponibilidade = true;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_itens) LOOP
    v_missa_id := NULLIF(v_item->>'missa_padrao_id', '')::uuid;
    v_vigencia := v_item->>'vigencia';
    v_ini      := COALESCE(NULLIF(v_item->>'data_inicio', '')::date, v_hoje);
    v_fim      := NULLIF(v_item->>'data_fim', '')::date;

    IF NOT EXISTS (
      SELECT 1 FROM missas_padrao
      WHERE id = v_missa_id AND paroquia_id = v_paroquia_id
        AND ativo = true AND exige_disponibilidade = true
    ) THEN
      RAISE EXCEPTION 'Missa inválida para o formulário de disponibilidade';
    END IF;

    IF v_vigencia = 'sem_fim' THEN
      v_fim := NULL;
    ELSIF v_vigencia = 'ferias' THEN
      IF v_fim IS NULL THEN
        RAISE EXCEPTION 'Informe até quando vão as suas férias';
      END IF;
      IF v_fim < v_ini THEN
        RAISE EXCEPTION 'A data final das férias deve ser depois da data inicial';
      END IF;
    ELSE
      RAISE EXCEPTION 'Vigência inválida: %', v_vigencia;
    END IF;

    INSERT INTO membro_disponibilidades_missa
      (paroquia_id, membro_id, missa_padrao_id, vigencia, data_inicio, data_fim, observacao)
    VALUES
      (v_paroquia_id, v_membro_id, v_missa_id, v_vigencia, v_ini, v_fim,
       NULLIF(trim(v_item->>'observacao'), ''))
    ON CONFLICT (membro_id, missa_padrao_id) DO UPDATE
      SET vigencia = EXCLUDED.vigencia, data_inicio = EXCLUDED.data_inicio,
          data_fim = EXCLUDED.data_fim, observacao = EXCLUDED.observacao,
          updated_at = now();
    v_total := v_total + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'total', v_total);
END;
$$;

-- ── 3c. RPC: visão da coordenação ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.coord_get_disponibilidades_missa(p_paroquia_id UUID)
RETURNS TABLE (
  membro_id UUID, membro_nome TEXT, missa_padrao_id UUID, missa_nome TEXT,
  dia_semana SMALLINT, hora_inicio TIME, vigencia TEXT, data_inicio DATE,
  data_fim DATE, observacao TEXT, updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- COALESCE: current_paroquia_id() é NULL para quem não tem profile, e
  -- NOT (NULL OR false) daria NULL, deixando passar sem permissão.
  IF NOT COALESCE(
    p_paroquia_id = public.current_paroquia_id()
    OR public._portal_is_admin(p_paroquia_id)
    OR public.is_coordenador_da_paroquia(p_paroquia_id),
    false
  ) THEN
    RAISE EXCEPTION 'Sem permissão para ver as disponibilidades desta paróquia';
  END IF;

  RETURN QUERY
  SELECT d.membro_id, m.nome::text, d.missa_padrao_id, mp.nome::text,
         mp.dia_semana::smallint, mp.hora_inicio, d.vigencia, d.data_inicio,
         d.data_fim, d.observacao, d.updated_at
  FROM membro_disponibilidades_missa d
  JOIN membros m        ON m.id = d.membro_id
  JOIN missas_padrao mp ON mp.id = d.missa_padrao_id
  WHERE d.paroquia_id = p_paroquia_id
    AND m.ativo = true
  ORDER BY mp.hora_inicio, mp.dia_semana, m.nome;
END;
$$;

REVOKE ALL ON FUNCTION public.membro_get_form_disponibilidade()               FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.membro_salvar_disponibilidades_missa(JSONB)     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_get_disponibilidades_missa(UUID)          FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.membro_get_form_disponibilidade()            TO authenticated;
GRANT EXECUTE ON FUNCTION public.membro_salvar_disponibilidades_missa(JSONB)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_get_disponibilidades_missa(UUID)       TO authenticated;

NOTIFY pgrst, 'reload schema';
