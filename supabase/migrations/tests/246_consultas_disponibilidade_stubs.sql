-- Stubs mínimos do schema do Supabase para testar a migration 246 localmente (NÃO usar em produção).
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE TABLE paroquias (id uuid PRIMARY KEY, nome text);
CREATE TABLE membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid REFERENCES paroquias, nome text, auth_user_id uuid, ativo bool DEFAULT true, conta_ativada bool DEFAULT true);
CREATE TABLE ministerios (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text, ativo bool DEFAULT true);
CREATE TABLE membro_ministerios (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), membro_id uuid, ministerio_id uuid);
CREATE TABLE atuacoes_pastorais (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text, ativo bool DEFAULT true);
CREATE TABLE membro_atuacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), membro_id uuid, atuacao_id uuid);
CREATE TABLE tipos_missa (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text);
CREATE TABLE user_roles (user_id uuid, paroquia_id uuid, role text);
CREATE TABLE notificacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, titulo text NOT NULL, mensagem text, tipo text NOT NULL DEFAULT 'aviso' CHECK (tipo IN ('aviso','alerta','urgente','sistema')), lida bool DEFAULT false, destinatario_id uuid, criada_por uuid, link_referencia text, apenas_admin bool DEFAULT false, apenas_coordenacao bool DEFAULT false, created_at timestamptz DEFAULT now());
CREATE TABLE indisponibilidades (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, membro_id uuid, data date, motivo text);
CREATE TABLE missas_padrao (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text);
CREATE FUNCTION _portal_membro_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM membros WHERE auth_user_id = auth.uid() AND ativo LIMIT 1 $$;
GRANT SELECT ON indisponibilidades, missas_padrao, membros, ministerios, tipos_missa TO authenticated;
