-- Migration 264 — Presença de paramentados em Missas Solenes gera pontos de mérito.
--
-- PROBLEMA: ao publicar uma solene (ou "Todos paramentados") o sistema cria um evento em
-- formacoes_eventos (escala_id preenchido) e a coordenação marca presente/ausente na aba
-- Presenças. Essa marcação fazia só UPDATE em presencas_eventos: nenhum ponto era gerado.
-- Só os escalados pontuavam (via escala_membros.status = 'presente').
--
-- SOLUÇÃO: trigger em presencas_eventos, só para eventos vinculados a uma escala:
--   presente = true  → grava historico_participacoes (tipo_evento 'solenidade', origem 'agenda')
--                      com a mesma pontuação que um escalado recebe (solene/bispo/comum) e
--                      preenche presencas_eventos.pontuacao_recebida;
--   presente != true → remove esses pontos.
-- Quem está escalado na própria missa NÃO recebe duas vezes (já pontua pela escala).
-- Formações comuns (escala_id nulo) não mudam.
-- O score do membro é recalculado pelo trigger on_historico_score_recalc (migration 038).
-- Idempotente.

CREATE OR REPLACE FUNCTION public._trg_presencas_eventos_pontuar_solene()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_evento_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.evento_id ELSE NEW.evento_id END;
  v_membro_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.membro_id ELSE NEW.membro_id END;
  v_ev        record;
  v_solene    boolean;
  v_bispo     boolean;
  v_pontos    integer;
BEGIN
  SELECT fe.paroquia_id, fe.titulo, fe.data_inicio, fe.escala_id
    INTO v_ev
    FROM public.formacoes_eventos fe
   WHERE fe.id = v_evento_id;

  IF NOT FOUND OR v_ev.escala_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE' OR NEW.presente IS DISTINCT FROM true
     OR EXISTS (
       SELECT 1 FROM public.escala_membros em
        WHERE em.escala_id = v_ev.escala_id
          AND em.membro_id = v_membro_id
          AND (em.ativo IS NULL OR em.ativo = true)
     )
     OR EXISTS (
       -- Marcado no bloco "Paramentados sem função" da escala (migrations 262/263)
       SELECT 1 FROM public.escala_convocacoes c
        WHERE c.escala_id = v_ev.escala_id
          AND c.membro_id = v_membro_id
          AND c.paramentado = true
          AND c.status = 'presente'
     )
     OR EXISTS (
       -- Já pontuou nesta solene pela convocação/paramentados (migration 262, coord_registrar_paramentados)
       SELECT 1 FROM public.historico_participacoes hp
        WHERE hp.membro_id = v_membro_id
          AND hp.escala_id = v_ev.escala_id
          AND hp.tipo_evento = 'convocacao_solene'
          AND coalesce(hp.anulada, false) = false
          AND hp.pontos > 0
     ) THEN
    -- Não presente, ou já pontua como escalado/convocado: sem pontos de evento.
    DELETE FROM public.historico_participacoes
     WHERE membro_id = v_membro_id
       AND referencia_id = v_evento_id
       AND tipo_evento = 'solenidade';
    IF TG_OP <> 'DELETE' THEN NEW.pontuacao_recebida := 0; END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  SELECT coalesce(e.solene, false), coalesce(e.tem_bispo, false)
    INTO v_solene, v_bispo
    FROM public.escalas e WHERE e.id = v_ev.escala_id;

  v_pontos := public._get_pontos_status(v_ev.paroquia_id, 'presente', coalesce(v_solene, false), coalesce(v_bispo, false));

  INSERT INTO public.historico_participacoes
    (paroquia_id, membro_id, tipo_evento, origem, referencia_id, descricao, presenca, data, pontos)
  VALUES
    (v_ev.paroquia_id, v_membro_id, 'solenidade', 'agenda', v_evento_id,
     v_ev.titulo, 'presente', (v_ev.data_inicio AT TIME ZONE 'America/Sao_Paulo')::date, v_pontos)
  ON CONFLICT (membro_id, referencia_id)
    WHERE referencia_id IS NOT NULL AND tipo_evento <> 'escala'
  DO UPDATE SET pontos = EXCLUDED.pontos, presenca = EXCLUDED.presenca, descricao = EXCLUDED.descricao;

  NEW.pontuacao_recebida := v_pontos;
  RETURN NEW;
END;
$$;

-- Nome depois de trg_presencas_eventos_lista_confirmada (ordem alfabética): a trava de lista
-- confirmada roda antes.
DROP TRIGGER IF EXISTS trg_presencas_eventos_pontuar_solene ON public.presencas_eventos;
CREATE TRIGGER trg_presencas_eventos_pontuar_solene
  BEFORE INSERT OR UPDATE OF presente OR DELETE ON public.presencas_eventos
  FOR EACH ROW EXECUTE FUNCTION public._trg_presencas_eventos_pontuar_solene();

-- Reaplica para presenças de solene que já estavam marcadas como presente (sem pontos até aqui).
UPDATE public.presencas_eventos pe
   SET presente = true
  FROM public.formacoes_eventos fe
 WHERE fe.id = pe.evento_id AND fe.escala_id IS NOT NULL AND pe.presente IS TRUE;

NOTIFY pgrst, 'reload schema';
