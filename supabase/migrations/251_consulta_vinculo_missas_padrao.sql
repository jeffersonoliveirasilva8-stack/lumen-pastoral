-- Migration 251 — Consulta recorrente vinculada às Missas Padrão + justificativa
--
-- 1) Ao publicar uma consulta RECORRENTE (sem data final), cada dia da semana
--    vira uma Missa Padrão (dia, horário, local, tipo e funções da consulta),
--    ou reaproveita uma já existente no mesmo dia/horário/tipo. Assim a missa
--    aparece em "Missas Padrão" e na lista "Missas que não consegue servir" de
--    todos os membros.
-- 2) Quando o membro responde, o resultado é gravado em
--    membros.missas_nao_pode_ids: se ele respondeu NÃO em todas as suas funções
--    naquele dia da semana, a missa padrão entra na lista; caso contrário sai.
-- 3) Quem responde NÃO para todos os dias e funções precisa dar uma
--    justificativa (campo observação, mínimo 3 caracteres).
-- 4) coord_vincular_consulta_missas_padrao(consulta): faz o passo 1 e 2 para uma
--    consulta recorrente já publicada (idempotente), p.ex. a que já está aberta.
--
-- Consultas por datas (não recorrentes) não criam missa padrão. Idempotente.
-- Depende da 246/248/249.

ALTER TABLE public.consulta_disponibilidade_datas
  ADD COLUMN IF NOT EXISTS missa_padrao_id UUID REFERENCES public.missas_padrao(id) ON DELETE SET NULL;

-- Cria/reaproveita as missas padrão de uma consulta recorrente.
CREATE OR REPLACE FUNCTION public._consulta_vincular_missas_padrao(p_consulta_id UUID)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c    public.consultas_disponibilidade%ROWTYPE;
  v_dt   RECORD;
  v_dow  INT;
  v_mid  UUID;
  v_nome TEXT;
  v_dias TEXT[] := ARRAY['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  v_n    INT := 0;
BEGIN
  SELECT * INTO v_c FROM public.consultas_disponibilidade WHERE id = p_consulta_id;
  IF NOT FOUND OR NOT v_c.recorrente THEN RETURN 0; END IF;

  FOR v_dt IN
    SELECT id, data FROM public.consulta_disponibilidade_datas
     WHERE consulta_id = p_consulta_id AND missa_padrao_id IS NULL
     ORDER BY data
  LOOP
    v_dow := EXTRACT(dow FROM v_dt.data)::int;  -- 0 = domingo … 6 = sábado

    SELECT id INTO v_mid FROM public.missas_padrao
     WHERE paroquia_id = v_c.paroquia_id AND dia_semana = v_dow AND ativo
       AND hora_inicio = v_c.hora_inicio
       AND tipo_missa_id IS NOT DISTINCT FROM v_c.tipo_missa_id
     ORDER BY created_at LIMIT 1;

    IF v_mid IS NULL THEN
      v_nome := v_c.titulo || ' - ' || v_dias[v_dow + 1];
      INSERT INTO public.missas_padrao
        (paroquia_id, nome, dia_semana, hora_inicio, hora_fim, local, tipo_missa_id, ativo)
      VALUES
        (v_c.paroquia_id, v_nome, v_dow, v_c.hora_inicio, v_c.hora_fim, v_c.local, v_c.tipo_missa_id, true)
      RETURNING id INTO v_mid;

      INSERT INTO public.missa_padrao_funcoes (missa_padrao_id, ministerio_id, quantidade)
      SELECT v_mid, f.ministerio_id, f.quantidade
        FROM public.consulta_disponibilidade_funcoes f
       WHERE f.consulta_id = p_consulta_id
      ON CONFLICT (missa_padrao_id, ministerio_id) DO NOTHING;
    END IF;

    UPDATE public.consulta_disponibilidade_datas SET missa_padrao_id = v_mid WHERE id = v_dt.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

-- Reflete a resposta do membro em membros.missas_nao_pode_ids.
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
END;
$$;

-- Publicar: igual à 249 + cria/vincula as missas padrão (consulta recorrente).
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

  PERFORM public._consulta_vincular_missas_padrao(v_c.id);

  -- Canais extras (push, e-mail, WhatsApp), em melhor esforço: nunca falham a publicação.
  PERFORM public._consulta_notificar_canais(v_c.id);

  RETURN jsonb_build_object('ok', true, 'id', v_c.id, 'destinatarios', v_total);
END;
$$;

-- Vincula uma consulta recorrente JÁ publicada às Missas Padrão e aplica as
-- respostas já recebidas. Idempotente.
CREATE OR REPLACE FUNCTION public.coord_vincular_consulta_missas_padrao(p_consulta_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c      public.consultas_disponibilidade%ROWTYPE;
  v_criadas INT;
  v_m      UUID;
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
  RETURN jsonb_build_object('ok', true, 'vinculadas', v_criadas);
END;
$$;

-- Responder: igual à 246 + justificativa obrigatória se nenhuma data/função for
-- possível + reflexo em missas_nao_pode_ids.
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

  -- Não pode em nenhum dia/função → justificativa obrigatória.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_respostas) AS r WHERE (r ->> 'disponivel')::boolean)
     AND (v_obs IS NULL OR char_length(v_obs) < 3) THEN
    RAISE EXCEPTION 'Você marcou que não pode em nenhum dia. Escreva uma justificativa para a coordenação';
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

  PERFORM public._consulta_sincronizar_membro(p_consulta_id, v_membro);

  RETURN jsonb_build_object('ok', true, 'total', v_validas);
END;
$$;

REVOKE ALL ON FUNCTION public._consulta_vincular_missas_padrao(UUID)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._consulta_sincronizar_membro(UUID, UUID)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coord_publicar_consulta(UUID)                      FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.coord_vincular_consulta_missas_padrao(UUID)        FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.membro_responder_consulta(UUID, JSONB, TEXT)       FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coord_publicar_consulta(UUID)                   TO authenticated;
GRANT EXECUTE ON FUNCTION public.coord_vincular_consulta_missas_padrao(UUID)     TO authenticated;
GRANT EXECUTE ON FUNCTION public.membro_responder_consulta(UUID, JSONB, TEXT)    TO authenticated;

NOTIFY pgrst, 'reload schema';
