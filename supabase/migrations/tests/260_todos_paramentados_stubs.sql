DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE TABLE paroquias (id uuid PRIMARY KEY, nome text);
CREATE TABLE membros (id uuid PRIMARY KEY, paroquia_id uuid, nome text, auth_user_id uuid, ativo bool DEFAULT true, tipo_acesso text, whatsapp_opt_in bool DEFAULT false, whatsapp_telefone text);
CREATE TABLE escalas (id uuid PRIMARY KEY, paroquia_id uuid, titulo text, data date, hora_inicio time, status text, todos_paramentados bool DEFAULT false);
CREATE TABLE formacoes_eventos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, titulo text, tipo text, data_inicio timestamptz, observacoes text, criado_por uuid, escala_id uuid, obrigatorio bool DEFAULT false, ativo bool DEFAULT true);
CREATE TABLE presencas_eventos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), evento_id uuid, membro_id uuid, presente bool, confirmado_pelo_membro bool NOT NULL DEFAULT false, justificativa text);
CREATE TABLE notificacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, titulo text NOT NULL, mensagem text, tipo text NOT NULL DEFAULT 'aviso' CHECK (tipo IN ('aviso','alerta','urgente','sistema')), lida bool DEFAULT false, destinatario_id uuid, link_referencia text, apenas_admin bool DEFAULT false, apenas_coordenacao bool DEFAULT false);
CREATE TABLE whatsapp_outbox (evento_id uuid PRIMARY KEY, evento_ref_id uuid, evento_tipo text, membro_id uuid, paroquia_id uuid, payload jsonb);
CREATE FUNCTION _portal_membro_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM membros WHERE auth_user_id = auth.uid() AND ativo LIMIT 1 $$;
CREATE FUNCTION _portal_is_admin(p uuid) RETURNS bool LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION _portal_is_coord(p uuid) RETURNS bool LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM membros WHERE id = p AND tipo_acesso = 'coordenador') $$;
CREATE FUNCTION public._outbox_evento_id(a uuid, b text, c uuid) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(a::text||b||c::text)::uuid $$;
CREATE FUNCTION public._outbox_insert_safe(p_evento_id uuid, p_evento_ref_id uuid, p_evento_tipo text, p_membro_id uuid, p_paroquia_id uuid, p_payload jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN INSERT INTO whatsapp_outbox VALUES (p_evento_id,p_evento_ref_id,p_evento_tipo,p_membro_id,p_paroquia_id,p_payload) ON CONFLICT DO NOTHING; RETURN true; END $$;
INSERT INTO paroquias VALUES ('00000000-0000-0000-0000-00000000000a','Matriz');
INSERT INTO membros (id, paroquia_id, nome, auth_user_id, tipo_acesso, whatsapp_opt_in, whatsapp_telefone, ativo) VALUES
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000a','Jeff Coord','00000000-0000-0000-0000-0000000000c1','coordenador',true,'5511',true),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000000a','Ana Silva',null,'membro',true,'5512',true),
 ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-00000000000a','Beto',null,'membro',false,null,true),
 ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-00000000000a','Inativo',null,'membro',true,'5513',false),
 ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-00000000000a','Membro comum','00000000-0000-0000-0000-0000000000c5','membro',false,null,true);
INSERT INTO escalas VALUES
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-00000000000a','Natal','2026-12-24','20:00','publicada',true),
 ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-00000000000a','Comum','2026-12-20','19:00','publicada',false),
 ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-00000000000a','Rascunho','2026-12-25','10:00','rascunho',true);
