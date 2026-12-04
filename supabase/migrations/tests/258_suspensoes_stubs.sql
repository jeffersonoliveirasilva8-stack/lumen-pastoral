-- Stubs mínimos para testar a migration 258 localmente (NÃO usar em produção).
--   createdb t258
--   psql -q -v ON_ERROR_STOP=1 -d t258 -f tests/258_suspensoes_stubs.sql
--   psql -q -v ON_ERROR_STOP=1 -d t258 -f 189_fase6c_presenca.sql
--   (cria dados legados — ver testes)  psql -d t258 -f tests/258_suspensoes_legado_antes.sql
--   psql -q -v ON_ERROR_STOP=1 -d t258 -f 258_suspensoes_aprovacao.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t258 -f tests/258_suspensoes_tests.sql
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE TABLE paroquias (id uuid PRIMARY KEY, nome text);
CREATE TABLE membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid REFERENCES paroquias, nome text,
  auth_user_id uuid, ativo bool DEFAULT true, tipo_acesso text DEFAULT 'membro');
CREATE TABLE profiles (id uuid PRIMARY KEY, paroquia_id uuid, nome_completo text);
CREATE TABLE user_roles (user_id uuid, paroquia_id uuid, role text);
CREATE TABLE coordenadores (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, membro_id uuid, nome text, ativo bool DEFAULT true);
CREATE TABLE ministerios (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text);
CREATE TABLE membro_ministerios (membro_id uuid, ministerio_id uuid);
CREATE TABLE escalas (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid);
CREATE TABLE escala_membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), escala_id uuid, membro_id uuid, ministerio_id uuid, status text);
CREATE TABLE historico_participacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, membro_id uuid, escala_id uuid,
  ministerio_id uuid, presenca text, data date);
CREATE TABLE notificacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, titulo text NOT NULL, mensagem text,
  tipo text NOT NULL DEFAULT 'aviso', lida bool DEFAULT false, apenas_admin bool DEFAULT false, apenas_coordenacao bool DEFAULT false,
  link_referencia text, created_at timestamptz DEFAULT now());
CREATE TABLE audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, actor_user_id uuid, actor_nome text,
  entidade text NOT NULL, entidade_id uuid, acao text NOT NULL, dados_anteriores jsonb, dados_novos jsonb, created_at timestamptz NOT NULL DEFAULT now());
-- _portal_is_admin real (010)
CREATE OR REPLACE FUNCTION public._portal_is_admin(p_paroquia_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id   = auth.uid()
      AND paroquia_id = p_paroquia_id
      AND role IN ('super_admin', 'admin_paroquial', 'lider')
  )
$$;
-- _notify_coordenacao real (023)
CREATE OR REPLACE FUNCTION public._notify_coordenacao(
  p_paroquia_id uuid,
  p_titulo      text,
  p_mensagem    text,
  p_tipo        text DEFAULT 'alerta',
  p_link        text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
BEGIN
  INSERT INTO public.notificacoes
    (paroquia_id, titulo, mensagem, tipo, lida, apenas_admin, apenas_coordenacao, link_referencia)
  VALUES
    (p_paroquia_id, p_titulo, p_mensagem, p_tipo, false, false, true, p_link);
END;
$$;
-- fn_audit_trigger real (009)
CREATE OR REPLACE FUNCTION public.fn_audit_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_paroquia_id    uuid;
  v_entidade_id    uuid;
  v_dados_ant      jsonb;
  v_dados_novos    jsonb;
  v_actor_id       uuid;
  v_actor_nome     text;
  v_acao           text;

  -- Campos a omitir dos dados auditados (sensíveis ou desnecessários)
  v_omit_fields    text[] := ARRAY[
    'token_acesso', 'token_acesso_expires_at',
    'cpf', 'rg', 'senha', 'password'
  ];
BEGIN
  v_acao := TG_OP;  -- INSERT, UPDATE, DELETE

  -- ── Identifica o actor pelo JWT ──
  BEGIN
    v_actor_id := auth.uid();
  EXCEPTION WHEN OTHERS THEN
    v_actor_id := NULL;
  END;

  IF v_actor_id IS NOT NULL THEN
    SELECT nome_completo INTO v_actor_nome
    FROM public.profiles WHERE id = v_actor_id;
  END IF;

  -- ── Extrai paroquia_id e entidade_id ──
  CASE TG_OP
    WHEN 'INSERT', 'UPDATE' THEN
      v_dados_novos := to_jsonb(NEW);
      v_entidade_id := (to_jsonb(NEW) ->> 'id')::uuid;
      v_paroquia_id := (to_jsonb(NEW) ->> 'paroquia_id')::uuid;
    WHEN 'DELETE' THEN
      v_dados_ant   := to_jsonb(OLD);
      v_entidade_id := (to_jsonb(OLD) ->> 'id')::uuid;
      v_paroquia_id := (to_jsonb(OLD) ->> 'paroquia_id')::uuid;
  END CASE;

  IF TG_OP = 'UPDATE' THEN
    v_dados_ant := to_jsonb(OLD);
  END IF;

  -- ── Remove campos sensíveis ──
  DECLARE
    v_field text;
  BEGIN
    FOREACH v_field IN ARRAY v_omit_fields LOOP
      v_dados_novos := v_dados_novos - v_field;
      v_dados_ant   := v_dados_ant   - v_field;
    END LOOP;
  END;

  -- ── Em UPDATE, guarda apenas os campos que mudaram ──
  IF TG_OP = 'UPDATE' THEN
    DECLARE
      v_key      text;
      v_changed  jsonb := '{}'::jsonb;
    BEGIN
      FOR v_key IN SELECT jsonb_object_keys(v_dados_novos) LOOP
        IF (v_dados_ant ->> v_key) IS DISTINCT FROM (v_dados_novos ->> v_key) THEN
          v_changed := v_changed || jsonb_build_object(v_key, v_dados_novos -> v_key);
        END IF;
      END LOOP;
      -- Se nada mudou de fato, não registra
      IF v_changed = '{}'::jsonb THEN
        RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
      END IF;
      v_dados_novos := v_changed;
    END;
  END IF;

  -- ── Insere o log ──
  INSERT INTO public.audit_logs (
    paroquia_id, actor_user_id, actor_nome,
    entidade, entidade_id, acao,
    dados_anteriores, dados_novos
  ) VALUES (
    v_paroquia_id, v_actor_id, v_actor_nome,
    TG_TABLE_NAME, v_entidade_id, v_acao,
    v_dados_ant, v_dados_novos
  );

  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;

EXCEPTION WHEN OTHERS THEN
  -- Audit failure NEVER blocks the operation
  RAISE WARNING '[audit] Falha ao registrar log de % em %: %', TG_OP, TG_TABLE_NAME, SQLERRM;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
