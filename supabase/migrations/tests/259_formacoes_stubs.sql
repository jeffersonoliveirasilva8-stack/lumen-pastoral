-- Stubs mínimos do schema do Supabase para testar a migration 259 localmente (NÃO usar em produção).
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE TABLE paroquias (id uuid PRIMARY KEY, nome text);
CREATE TABLE profiles (id uuid PRIMARY KEY, paroquia_id uuid, nome_completo text);
CREATE TABLE user_roles (user_id uuid, paroquia_id uuid, role text);
CREATE TABLE membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text, auth_user_id uuid, email text, ativo bool DEFAULT true);
CREATE TABLE formacoes_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, titulo text NOT NULL,
  tipo text NOT NULL DEFAULT 'formacao', data_inicio timestamptz NOT NULL, ativo bool NOT NULL DEFAULT true,
  escala_id uuid, observacoes text);
CREATE TABLE presencas_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), evento_id uuid NOT NULL REFERENCES formacoes_eventos ON DELETE CASCADE,
  membro_id uuid NOT NULL, presente bool, justificativa text, confirmado_pelo_membro bool NOT NULL DEFAULT false, pontuacao_recebida int,
  UNIQUE (evento_id, membro_id));
CREATE TABLE formacoes_materiais (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, evento_id uuid, titulo text NOT NULL, tipo text NOT NULL DEFAULT 'documento', url text, publicado bool NOT NULL DEFAULT false, ordem int NOT NULL DEFAULT 0);
CREATE FUNCTION current_paroquia_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT paroquia_id FROM profiles WHERE id = auth.uid() $$;
CREATE FUNCTION _portal_membro_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM membros WHERE auth_user_id = auth.uid() AND ativo LIMIT 1 $$;
CREATE FUNCTION _portal_membro_paroquia(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT paroquia_id FROM membros WHERE id = p $$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'),1)-1] $$;
-- RLS ampla como em produção (006_rls_gaps): qualquer usuário da paróquia escreve
ALTER TABLE formacoes_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE presencas_eventos ENABLE ROW LEVEL SECURITY;
CREATE POLICY fe_all ON formacoes_eventos FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY pe_all ON presencas_eventos FOR ALL USING (true) WITH CHECK (true);
GRANT USAGE ON SCHEMA public, auth, storage TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL ON storage.objects TO authenticated;
