-- Testes da migration 249 (avisos por push, e-mail e WhatsApp). Local e descartável:
--   createdb t249; aplicar: tests/246_consultas_disponibilidade_stubs.sql, 246_*.sql, 248_*.sql,
--   tests/246_consultas_disponibilidade_concorrencia_seed.sql, 249_*.sql, 252_*.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t249 -f tests/249_consulta_canais_tests.sql
\set ON_ERROR_STOP on
CREATE SCHEMA tst; GRANT USAGE ON SCHEMA tst TO PUBLIC;
CREATE FUNCTION tst.eq(label text, a anyelement, b anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN IF a IS NOT DISTINCT FROM b THEN RETURN 'ok '||label||' = '||a::text; END IF;
  RAISE EXCEPTION 'FALHOU %: obtido % esperado %', label, a, b; END $$;
-- stubs da infraestrutura de canais
ALTER TABLE membros ADD COLUMN email text, ADD COLUMN whatsapp_opt_in boolean DEFAULT false, ADD COLUMN whatsapp_telefone text;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE TABLE _push_config (key text PRIMARY KEY, val text);
CREATE TABLE tst_http (url text, headers jsonb, body jsonb);
CREATE SCHEMA net;
CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb) RETURNS bigint LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('tst.http_falha', true) = '1' THEN RAISE EXCEPTION 'pg_net indisponível'; END IF;
  INSERT INTO tst_http VALUES (url, headers, body); RETURN 1; END $$;
CREATE TABLE whatsapp_outbox (evento_id uuid PRIMARY KEY, evento_ref_id uuid, evento_tipo text, membro_id uuid, paroquia_id uuid, payload jsonb, status text, next_attempt_at timestamptz);
CREATE FUNCTION public._outbox_evento_id(p_membro_id uuid, p_evento_tipo text, p_evento_ref_id uuid) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (substring(md5(p_membro_id::text||p_evento_tipo||p_evento_ref_id::text) FROM 1 FOR 8)||'-'||substring(md5(p_membro_id::text||p_evento_tipo||p_evento_ref_id::text) FROM 9 FOR 4)||'-'||substring(md5(p_membro_id::text||p_evento_tipo||p_evento_ref_id::text) FROM 13 FOR 4)||'-'||substring(md5(p_membro_id::text||p_evento_tipo||p_evento_ref_id::text) FROM 17 FOR 4)||'-'||substring(md5(p_membro_id::text||p_evento_tipo||p_evento_ref_id::text) FROM 21 FOR 12))::uuid $$;
CREATE FUNCTION public._outbox_insert_safe(p_evento_id uuid, p_evento_ref_id uuid, p_evento_tipo text, p_membro_id uuid, p_paroquia_id uuid, p_payload jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE n bigint; BEGIN
  INSERT INTO public.whatsapp_outbox VALUES (p_evento_id,p_evento_ref_id,p_evento_tipo,p_membro_id,p_paroquia_id,p_payload,'pending',now()) ON CONFLICT (evento_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n > 0; END $$;
-- dados: M1 e M2 com WhatsApp (opt-in + telefone), M3 opt-in sem telefone, M4 sem opt-in; e-mails de M1 e M3
UPDATE membros SET whatsapp_opt_in=true, whatsapp_telefone='5511999990001' WHERE id='b0000000-0000-0000-0000-000000000001';
UPDATE membros SET whatsapp_opt_in=true, whatsapp_telefone='5511999990002' WHERE id='b0000000-0000-0000-0000-000000000002';
UPDATE membros SET whatsapp_opt_in=true, whatsapp_telefone='' WHERE id='b0000000-0000-0000-0000-000000000003';
INSERT INTO auth.users VALUES ('b0000000-0000-0000-0000-000000000001','ana@x.com'),('b0000000-0000-0000-0000-000000000003','carla@x.com');
INSERT INTO _push_config VALUES ('internal_push_secret','ps'),('internal_email_secret','es');

SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT set_config('t.base', jsonb_build_object('titulo','Missa das 6h','hora_inicio','06:00','prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
  'datas',jsonb_build_array((current_date+2)::text,(current_date+3)::text),
  'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2)))::text, false);
SELECT (coord_salvar_consulta('10000000-0000-0000-0000-000000000001', NULL, current_setting('t.base')::jsonb)->>'id') AS cid \gset
\echo '=== publicar dispara os canais'
SELECT tst.eq('publicou', (coord_publicar_consulta(:'cid')->>'destinatarios')::int, 4);
SELECT tst.eq('1 chamada de push', (SELECT count(*) FROM tst_http WHERE url LIKE '%/send-push')::int, 1);
SELECT tst.eq('push com os 4 usuarios', (SELECT jsonb_array_length(body->'user_ids') FROM tst_http WHERE url LIKE '%/send-push'), 4);
SELECT tst.eq('push usa x-push-secret', (SELECT headers->>'x-push-secret' FROM tst_http WHERE url LIKE '%/send-push'), 'ps');
SELECT tst.eq('push envia Authorization (gateway)', (SELECT count(*) FROM tst_http WHERE url LIKE '%/send-push' AND headers->>'Authorization' LIKE 'Bearer eyJ%')::int, 1);
SELECT tst.eq('e-mails enviam Authorization (gateway)', (SELECT count(*) FROM tst_http WHERE url LIKE '%/send-email' AND headers->>'Authorization' LIKE 'Bearer eyJ%')::int, 2);
SELECT tst.eq('push abre o portal', (SELECT body->>'url' FROM tst_http WHERE url LIKE '%/send-push'), '/portal-membro/disponibilidade');
SELECT tst.eq('2 e-mails (so quem tem e-mail)', (SELECT count(*) FROM tst_http WHERE url LIKE '%/send-email')::int, 2);
SELECT tst.eq('e-mail template', (SELECT count(*) FROM tst_http WHERE url LIKE '%/send-email' AND body->>'template'='consulta_disponibilidade' AND headers->>'x-email-secret'='es')::int, 2);
SELECT tst.eq('whatsapp so com opt-in e telefone (2)', (SELECT count(*) FROM whatsapp_outbox)::int, 2);
SELECT tst.eq('whatsapp usa aviso_pastoral', (SELECT count(DISTINCT evento_tipo) FROM whatsapp_outbox WHERE evento_tipo='aviso_pastoral')::int, 1);
SELECT tst.eq('whatsapp contexto', (SELECT payload->'context'->>'nome_membro' FROM whatsapp_outbox WHERE membro_id='b0000000-0000-0000-0000-000000000001'), 'M1');
SELECT tst.eq('whatsapp nao vai p/ M3 (sem telefone) nem M4 (sem opt-in)', (SELECT count(*) FROM whatsapp_outbox WHERE membro_id IN ('b0000000-0000-0000-0000-000000000003','b0000000-0000-0000-0000-000000000004'))::int, 0);
SELECT tst.eq('notificacao no portal continua', (SELECT count(*) FROM notificacoes WHERE link_referencia='/portal-membro/disponibilidade')::int, 4);
\echo '=== WhatsApp idempotente'
SELECT public._consulta_notificar_canais(:'cid');
SELECT tst.eq('outbox sem duplicar', (SELECT count(*) FROM whatsapp_outbox)::int, 2);

\echo '=== falhas nos canais nao impedem a publicação'
TRUNCATE tst_http;
SELECT set_config('tst.http_falha','1',false);
SELECT (coord_salvar_consulta('10000000-0000-0000-0000-000000000001', NULL, current_setting('t.base')::jsonb || '{"titulo":"Outra"}')->>'id') AS cid2 \gset
SELECT tst.eq('publica mesmo com pg_net falhando', (coord_publicar_consulta(:'cid2')->>'destinatarios')::int, 4);
SELECT tst.eq('portal notificado mesmo assim', (SELECT count(*) FROM notificacoes WHERE titulo LIKE '%Outra')::int, 4);
SELECT set_config('tst.http_falha','0',false);
DELETE FROM _push_config;
SELECT (coord_salvar_consulta('10000000-0000-0000-0000-000000000001', NULL, current_setting('t.base')::jsonb || '{"titulo":"Terceira"}')->>'id') AS cid3 \gset
SELECT tst.eq('publica sem secrets configurados', (coord_publicar_consulta(:'cid3')->>'destinatarios')::int, 4);
SELECT tst.eq('sem secrets: nenhuma chamada http', (SELECT count(*) FROM tst_http)::int, 0);
\echo '=== helper nao exposto'
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN PERFORM public._consulta_notificar_canais(gen_random_uuid()); RAISE EXCEPTION 'FALHOU: helper executou como authenticated';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok helper negado ao authenticated'; END; END $$;
RESET ROLE;
\echo 'TODOS OS TESTES DA 249 PASSARAM'
