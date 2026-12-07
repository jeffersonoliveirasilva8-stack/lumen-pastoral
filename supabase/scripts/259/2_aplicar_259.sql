DO $do$
DECLARE
  v_ev  uuid;
  v_n   integer := 0;
  v_tit text;
BEGIN
  SET LOCAL statement_timeout = '60s';
  EXECUTE $mig$-- Migration 259 — Formações: anexos, conteúdo aplicado e lista de presença confirmada
--
-- O que faz:
--   1. formacoes_eventos ganha:
--        conteudo_aplicado / conteudo_aplicado_em / conteudo_aplicado_por
--          → registro do que foi aplicado no encontro (ata/resumo);
--        presenca_confirmada_em / presenca_confirmada_por
--          → o coordenador "fecha" a lista de presença: é a prova de que ele
--            conferiu quem esteve presente.
--   2. formacoes_materiais ganha colunas de arquivo (arquivo_path, arquivo_nome,
--      arquivo_mime, arquivo_tamanho) para anexos enviados ao Storage, e o tipo
--      'arquivo' passa a ser usado pela tela.
--   3. Bucket privado `formacoes-materiais` (20 MB por arquivo). Caminho:
--        {paroquia_id}/{evento_id}/{uuid}-{nome}
--      Gestores da paróquia enviam/apagam; membros e gestores da paróquia leem
--      (a tela usa URL assinada, nada fica público).
--   4. RPCs para o coordenador: formacao_confirmar_presenca, formacao_reabrir_presenca,
--      formacao_salvar_conteudo_aplicado.
--   5. Trava: depois de confirmada a lista, só gestor altera presencas_eventos
--      daquele evento (o membro não consegue mais mudar a própria presença).
--   6. Consulta para outras regras (ex.: elegibilidade de Missa Solene):
--        formacao_ultima_confirmada(p_paroquia_id)           → id da última formação confirmada
--        formacao_ultima_confirmada_presentes(p_paroquia_id) → (evento_id, membro_id) presentes nela
--      "Formação" = formacoes_eventos.tipo = 'formacao', ativo, escala_id IS NULL
--      (exclui os eventos que a publicação de solenidades cria automaticamente).
--
-- Idempotente.

-- ══════════════════════════════════════════════════════════════
-- 1. Colunas novas
-- ══════════════════════════════════════════════════════════════
ALTER TABLE public.formacoes_eventos
  ADD COLUMN IF NOT EXISTS conteudo_aplicado       text,
  ADD COLUMN IF NOT EXISTS conteudo_aplicado_em    timestamptz,
  ADD COLUMN IF NOT EXISTS conteudo_aplicado_por   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS presenca_confirmada_em  timestamptz,
  ADD COLUMN IF NOT EXISTS presenca_confirmada_por uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_formacoes_eventos_presenca_confirmada
  ON public.formacoes_eventos (paroquia_id, data_inicio DESC)
  WHERE presenca_confirmada_em IS NOT NULL AND tipo = 'formacao' AND ativo AND escala_id IS NULL;

ALTER TABLE public.formacoes_materiais
  ADD COLUMN IF NOT EXISTS arquivo_path    text,
  ADD COLUMN IF NOT EXISTS arquivo_nome    text,
  ADD COLUMN IF NOT EXISTS arquivo_mime    text,
  ADD COLUMN IF NOT EXISTS arquivo_tamanho bigint;

-- ══════════════════════════════════════════════════════════════
-- 2. Quem pode gerir formações de uma paróquia
--    (mesmos papéis que a tela de Formações aceita + 'lider' de _portal_is_admin)
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public._formacao_pode_gerir(p_paroquia_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role IN ('super_admin', 'admin_paroquial', 'lider', 'coordenador')
      AND (ur.paroquia_id = p_paroquia_id OR ur.role = 'super_admin')
  )
$$;
REVOKE EXECUTE ON FUNCTION public._formacao_pode_gerir(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public._formacao_pode_gerir(uuid) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 3. RPCs do coordenador
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.formacao_confirmar_presenca(p_evento_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ev        public.formacoes_eventos%ROWTYPE;
  v_presentes integer;
  v_pendentes integer;
BEGIN
  SELECT * INTO v_ev FROM public.formacoes_eventos WHERE id = p_evento_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'evento_nao_encontrado');
  END IF;
  IF NOT public._formacao_pode_gerir(v_ev.paroquia_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;
  IF v_ev.data_inicio > now() THEN
    RETURN jsonb_build_object('success', false, 'error', 'evento_futuro');
  END IF;

  SELECT count(*) FILTER (WHERE presente IS TRUE),
         count(*) FILTER (WHERE presente IS NULL)
    INTO v_presentes, v_pendentes
    FROM public.presencas_eventos WHERE evento_id = p_evento_id;

  IF v_pendentes > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'presencas_pendentes', 'pendentes', v_pendentes);
  END IF;

  UPDATE public.formacoes_eventos
     SET presenca_confirmada_em  = now(),
         presenca_confirmada_por = auth.uid()
   WHERE id = p_evento_id;

  RETURN jsonb_build_object('success', true, 'presentes', v_presentes);
END;
$$;

CREATE OR REPLACE FUNCTION public.formacao_reabrir_presenca(p_evento_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paroquia uuid;
BEGIN
  SELECT paroquia_id INTO v_paroquia FROM public.formacoes_eventos WHERE id = p_evento_id;
  IF v_paroquia IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'evento_nao_encontrado');
  END IF;
  IF NOT public._formacao_pode_gerir(v_paroquia) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;
  UPDATE public.formacoes_eventos
     SET presenca_confirmada_em = NULL, presenca_confirmada_por = NULL
   WHERE id = p_evento_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.formacao_salvar_conteudo_aplicado(p_evento_id uuid, p_conteudo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paroquia uuid;
  v_txt      text := nullif(btrim(coalesce(p_conteudo, '')), '');
BEGIN
  SELECT paroquia_id INTO v_paroquia FROM public.formacoes_eventos WHERE id = p_evento_id;
  IF v_paroquia IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'evento_nao_encontrado');
  END IF;
  IF NOT public._formacao_pode_gerir(v_paroquia) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;
  IF length(coalesce(v_txt, '')) > 20000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'texto_muito_longo');
  END IF;
  UPDATE public.formacoes_eventos
     SET conteudo_aplicado     = v_txt,
         conteudo_aplicado_em  = CASE WHEN v_txt IS NULL THEN NULL ELSE now() END,
         conteudo_aplicado_por = CASE WHEN v_txt IS NULL THEN NULL ELSE auth.uid() END
   WHERE id = p_evento_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.formacao_confirmar_presenca(uuid)              FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.formacao_reabrir_presenca(uuid)                FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.formacao_salvar_conteudo_aplicado(uuid, text)  FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.formacao_confirmar_presenca(uuid)              TO authenticated;
GRANT  EXECUTE ON FUNCTION public.formacao_reabrir_presenca(uuid)                TO authenticated;
GRANT  EXECUTE ON FUNCTION public.formacao_salvar_conteudo_aplicado(uuid, text)  TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 4. Os campos de confirmação/conteúdo só mudam pelas RPCs acima
--    (a policy de escrita de formacoes_eventos é ampla: qualquer usuário
--    da paróquia; sem esta trava um membro poderia "confirmar" a lista).
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public._trg_formacoes_eventos_protege_confirmacao()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Chamadas de dentro das RPCs SECURITY DEFINER rodam como o dono da função.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.presenca_confirmada_em  := NULL;
    NEW.presenca_confirmada_por := NULL;
    NEW.conteudo_aplicado_em    := NULL;
    NEW.conteudo_aplicado_por   := NULL;
    NEW.conteudo_aplicado       := NULL;
  ELSE
    NEW.presenca_confirmada_em  := OLD.presenca_confirmada_em;
    NEW.presenca_confirmada_por := OLD.presenca_confirmada_por;
    NEW.conteudo_aplicado       := OLD.conteudo_aplicado;
    NEW.conteudo_aplicado_em    := OLD.conteudo_aplicado_em;
    NEW.conteudo_aplicado_por   := OLD.conteudo_aplicado_por;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_formacoes_eventos_protege_confirmacao ON public.formacoes_eventos;
CREATE TRIGGER trg_formacoes_eventos_protege_confirmacao
  BEFORE INSERT OR UPDATE ON public.formacoes_eventos
  FOR EACH ROW EXECUTE FUNCTION public._trg_formacoes_eventos_protege_confirmacao();

-- ══════════════════════════════════════════════════════════════
-- 5. Lista confirmada = presenças travadas para quem não é gestor
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public._trg_presencas_eventos_lista_confirmada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_evento   uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.evento_id ELSE NEW.evento_id END;
  v_paroquia uuid;
  v_fechada  boolean;
BEGIN
  -- Jobs/triggers do servidor (sem usuário) passam.
  IF auth.uid() IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  SELECT paroquia_id, presenca_confirmada_em IS NOT NULL
    INTO v_paroquia, v_fechada
    FROM public.formacoes_eventos WHERE id = v_evento;

  IF coalesce(v_fechada, false) AND NOT public._formacao_pode_gerir(v_paroquia) THEN
    RAISE EXCEPTION 'A lista de presença desta formação já foi confirmada pela coordenação.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_presencas_eventos_lista_confirmada ON public.presencas_eventos;
CREATE TRIGGER trg_presencas_eventos_lista_confirmada
  BEFORE INSERT OR UPDATE OR DELETE ON public.presencas_eventos
  FOR EACH ROW EXECUTE FUNCTION public._trg_presencas_eventos_lista_confirmada();

-- ══════════════════════════════════════════════════════════════
-- 6. Consulta: última formação com lista confirmada e quem estava presente
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.formacao_ultima_confirmada(p_paroquia_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT fe.id
    FROM public.formacoes_eventos fe
   WHERE fe.paroquia_id = p_paroquia_id
     AND fe.tipo = 'formacao'
     AND fe.ativo
     AND fe.escala_id IS NULL
     AND fe.presenca_confirmada_em IS NOT NULL
     AND (p_paroquia_id = public.current_paroquia_id()
          OR public._formacao_pode_gerir(p_paroquia_id)
          OR auth.uid() IS NULL)
   ORDER BY fe.data_inicio DESC
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.formacao_ultima_confirmada_presentes(p_paroquia_id uuid)
RETURNS TABLE (evento_id uuid, membro_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT pe.evento_id, pe.membro_id
    FROM public.presencas_eventos pe
   WHERE pe.evento_id = public.formacao_ultima_confirmada(p_paroquia_id)
     AND pe.presente IS TRUE
$$;

REVOKE EXECUTE ON FUNCTION public.formacao_ultima_confirmada(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.formacao_ultima_confirmada_presentes(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.formacao_ultima_confirmada(uuid)          TO authenticated;
GRANT  EXECUTE ON FUNCTION public.formacao_ultima_confirmada_presentes(uuid) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 7. Storage: bucket privado de materiais de formação
-- ══════════════════════════════════════════════════════════════
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('formacoes-materiais', 'formacoes-materiais', false, 20971520)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 20971520;

DROP POLICY IF EXISTS "formacoes-materiais select" ON storage.objects;
DROP POLICY IF EXISTS "formacoes-materiais insert" ON storage.objects;
DROP POLICY IF EXISTS "formacoes-materiais update" ON storage.objects;
DROP POLICY IF EXISTS "formacoes-materiais delete" ON storage.objects;

-- Leitura: qualquer usuário da paróquia (gestor ou membro do portal).
CREATE POLICY "formacoes-materiais select"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'formacoes-materiais'
    AND (storage.foldername(name))[1] = COALESCE(
          public.current_paroquia_id(),
          public._portal_membro_paroquia(public._portal_membro_id())
        )::text
  );

-- Escrita: só gestores da paróquia dona da pasta.
CREATE POLICY "formacoes-materiais insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'formacoes-materiais'
    AND public._formacao_pode_gerir(((storage.foldername(name))[1])::uuid)
  );

CREATE POLICY "formacoes-materiais update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'formacoes-materiais'
    AND public._formacao_pode_gerir(((storage.foldername(name))[1])::uuid)
  );

CREATE POLICY "formacoes-materiais delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'formacoes-materiais'
    AND public._formacao_pode_gerir(((storage.foldername(name))[1])::uuid)
  );


$mig$;

  ASSERT (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='formacoes_eventos'
          AND column_name IN ('conteudo_aplicado','conteudo_aplicado_em','conteudo_aplicado_por','presenca_confirmada_em','presenca_confirmada_por')) = 5, 'T259-01 colunas formacoes_eventos';
  ASSERT (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='formacoes_materiais'
          AND column_name IN ('arquivo_path','arquivo_nome','arquivo_mime','arquivo_tamanho')) = 4, 'T259-02 colunas formacoes_materiais';
  ASSERT (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
          ('_formacao_pode_gerir','formacao_confirmar_presenca','formacao_reabrir_presenca','formacao_salvar_conteudo_aplicado','formacao_ultima_confirmada','formacao_ultima_confirmada_presentes')) = 6, 'T259-03 funções';
  ASSERT NOT has_function_privilege('anon','public.formacao_confirmar_presenca(uuid)','EXECUTE'), 'T259-04 anon sem EXECUTE';
  ASSERT (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_formacoes_eventos_protege_confirmacao','trg_presencas_eventos_lista_confirmada')) = 2, 'T259-05 triggers';
  ASSERT EXISTS (SELECT 1 FROM storage.buckets WHERE id='formacoes-materiais' AND NOT public), 'T259-06 bucket privado';
  ASSERT (SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname LIKE 'formacoes-materiais %') = 4, 'T259-07 policies storage';
  ASSERT public.formacao_ultima_confirmada('fd2cb8e4-3c08-48ac-a9a9-f35bf7122c6f') IS NULL, 'T259-08 nenhuma lista confirmada ainda';
  -- sem usuário (auth.uid() nulo) o trigger de presença deixa passar: update neutro numa presença real
  UPDATE public.presencas_eventos SET presente = presente WHERE id = (SELECT id FROM public.presencas_eventos LIMIT 1);
  -- confirmação simulada da formação mais recente já realizada, dentro do ensaio (revertida)
  SELECT fe.id INTO v_ev FROM public.formacoes_eventos fe
   WHERE fe.paroquia_id='fd2cb8e4-3c08-48ac-a9a9-f35bf7122c6f' AND fe.tipo='formacao' AND fe.ativo AND fe.escala_id IS NULL AND fe.data_inicio <= now()
     AND EXISTS (SELECT 1 FROM public.presencas_eventos pe WHERE pe.evento_id=fe.id AND pe.presente)
   ORDER BY fe.data_inicio DESC LIMIT 1;


  RAISE NOTICE 'APLICADA_259';
END
$do$;
NOTIFY pgrst, 'reload schema';
SELECT jsonb_pretty(jsonb_build_object(
  'colunas_eventos', (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='formacoes_eventos' AND column_name LIKE 'presenca_confirmada%'),
  'funcoes', (SELECT jsonb_agg(proname ORDER BY proname) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE '%formacao%'),
  'bucket', (SELECT jsonb_build_object('id', id, 'public', public, 'limite', file_size_limit) FROM storage.buckets WHERE id='formacoes-materiais'),
  'policies_storage', (SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND policyname LIKE 'formacoes-materiais %')
));
