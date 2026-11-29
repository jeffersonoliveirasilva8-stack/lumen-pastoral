-- Testes da migration 251 (consulta recorrente vinculada às Missas Padrão + justificativa). Local e descartável:
--   createdb t251; aplicar: tests/246_consultas_disponibilidade_stubs.sql, 246_*.sql, 248_*.sql,
--   tests/246_consultas_disponibilidade_concorrencia_seed.sql, [stubs de canais abaixo], 249_*.sql, 251_*.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t251 -f tests/251_consulta_vinculo_missas_padrao_tests.sql
--   (os stubs de canais da 249 são repetidos aqui; rode 249 antes deste arquivo, que os cria)
\set ON_ERROR_STOP on
\set P1 '''10000000-0000-0000-0000-000000000001'''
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
CREATE SCHEMA IF NOT EXISTS tst;
CREATE FUNCTION tst.err(q text, pat text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN others THEN
    IF SQLERRM ILIKE '%'||pat||'%' THEN RETURN 'ok erro esperado: '||SQLERRM; END IF;
    RAISE EXCEPTION 'FALHOU: erro inesperado "%" (esperava "%")', SQLERRM, pat;
  END;
  RAISE EXCEPTION 'FALHOU: deveria dar erro "%" em: %', pat, q;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA tst TO PUBLIC;
-- stubs de missas padrão
ALTER TABLE missas_padrao ADD COLUMN dia_semana smallint, ADD COLUMN hora_inicio time, ADD COLUMN hora_fim time, ADD COLUMN local text,
  ADD COLUMN tipo_missa_id uuid, ADD COLUMN ativo boolean DEFAULT true, ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE missa_padrao_funcoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), missa_padrao_id uuid REFERENCES missas_padrao ON DELETE CASCADE,
  ministerio_id uuid, quantidade smallint DEFAULT 1, UNIQUE (missa_padrao_id, ministerio_id));
ALTER TABLE membros ADD COLUMN missas_nao_pode_ids uuid[] NOT NULL DEFAULT '{}';
-- missa já existente na segunda 06:00 (deve ser reaproveitada)
INSERT INTO missas_padrao (id, paroquia_id, nome, dia_semana, hora_inicio) VALUES ('a0000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Existente seg 6h',1,'06:00');
-- responde com disponibilidade por dia da semana (dow) para o membro logado: p_nao = dias (dow) em que NÃO pode, em todas as funções
CREATE FUNCTION public.tst_resp(p_consulta uuid, p_nao int[], p_obs text) RETURNS void LANGUAGE sql AS $$
  SELECT membro_responder_consulta(p_consulta,
    (SELECT jsonb_agg(jsonb_build_object('data',d.data,'ministerio_id',f.ministerio_id,'disponivel', NOT (EXTRACT(dow FROM d.data)::int = ANY (p_nao))))
       FROM consulta_disponibilidade_datas d CROSS JOIN consulta_disponibilidade_funcoes f
      WHERE d.consulta_id=p_consulta AND f.consulta_id=p_consulta
        AND f.ministerio_id IN (SELECT unnest(ministerio_ids) FROM consulta_disponibilidade_destinatarios
                                 WHERE consulta_id=p_consulta AND membro_id=_portal_membro_id())),
    p_obs);
$$;

SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Missa das 6h','hora_inicio','06:00','hora_fim','07:00','local','Matriz','recorrente',true,
  'prazo_resposta',(now()+interval '3 days')::text,'publico','todos',
  'datas','["2001-01-01","2001-01-02","2001-01-03","2001-01-04","2001-01-05","2001-01-06"]'::jsonb,
  'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2),jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000002'))))->>'id') AS cid \gset
SELECT tst.eq('rascunho nao cria missa padrao', (SELECT count(*) FROM missas_padrao)::int, 1);
SELECT tst.err(format($$SELECT coord_vincular_consulta_missas_padrao(%L)$$, :'cid'),'Publique a consulta');
SELECT coord_publicar_consulta(:'cid');
\echo '=== publicar cria as missas padrão (seg a sáb) e reaproveita a existente'
SELECT tst.eq('6 dias vinculados', (SELECT count(*) FROM consulta_disponibilidade_datas WHERE consulta_id=:'cid' AND missa_padrao_id IS NOT NULL)::int, 6);
SELECT tst.eq('total de missas padrao = 1 existente + 5 novas', (SELECT count(*) FROM missas_padrao)::int, 6);
SELECT tst.eq('segunda reaproveitou a existente', (SELECT missa_padrao_id FROM consulta_disponibilidade_datas WHERE consulta_id=:'cid' AND data='2001-01-01'), 'a0000000-0000-0000-0000-000000000001'::uuid);
SELECT tst.eq('terca com horario, local e dia', (SELECT mp.dia_semana::text||' '||mp.hora_inicio::text||' '||mp.local FROM missas_padrao mp JOIN consulta_disponibilidade_datas d ON d.missa_padrao_id=mp.id WHERE d.data='2001-01-02'), '2 06:00:00 Matriz');
SELECT tst.eq('sabado = dia 6', (SELECT mp.dia_semana FROM missas_padrao mp JOIN consulta_disponibilidade_datas d ON d.missa_padrao_id=mp.id WHERE d.data='2001-01-06')::int, 6);
SELECT tst.eq('funcoes copiadas nas 5 novas (2 cada)', (SELECT count(*) FROM missa_padrao_funcoes)::int, 10);
SELECT tst.eq('nao cria domingo', (SELECT count(*) FROM missas_padrao WHERE dia_semana=0)::int, 0);
\echo '=== idempotência'
SELECT tst.eq('vincular de novo nao duplica', (coord_vincular_consulta_missas_padrao(:'cid')->>'vinculadas')::int, 0);
SELECT tst.eq('ainda 6 missas', (SELECT count(*) FROM missas_padrao)::int, 6);

\echo '=== resposta reflete em missas_nao_pode_ids'
-- Ana (2 funções): não pode terça(2) e sábado(6)
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst_resp(:'cid', ARRAY[2,6], NULL);
SELECT tst.eq('ana bloqueada em 2 missas', (SELECT cardinality(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000001')::int, 2);
SELECT tst.eq('ana bloqueada na terca e no sabado', (SELECT count(*) FROM membros m, consulta_disponibilidade_datas d WHERE m.id='b0000000-0000-0000-0000-000000000001' AND d.consulta_id=:'cid' AND d.missa_padrao_id = ANY (m.missas_nao_pode_ids) AND d.data IN ('2001-01-02','2001-01-06'))::int, 2);
-- refaz: agora só não pode sábado → terça sai da lista
SELECT tst_resp(:'cid', ARRAY[6], NULL);
SELECT tst.eq('refazer libera a terca', (SELECT cardinality(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000001')::int, 1);
-- bloqueio manual anterior de outra missa é preservado
UPDATE membros SET missas_nao_pode_ids = missas_nao_pode_ids || 'ffffffff-0000-0000-0000-000000000001'::uuid WHERE id='b0000000-0000-0000-0000-000000000001';
SELECT tst_resp(:'cid', ARRAY[6], NULL);
SELECT tst.eq('bloqueio manual preservado', ('ffffffff-0000-0000-0000-000000000001'::uuid = ANY (SELECT unnest(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000001')), true);
-- Beto (1 função) não afeta a Ana
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst_resp(:'cid', ARRAY[1], NULL);
SELECT tst.eq('beto bloqueado so na segunda (missa existente)', (SELECT missas_nao_pode_ids FROM membros WHERE id='b0000000-0000-0000-0000-000000000002'), ARRAY['a0000000-0000-0000-0000-000000000001'::uuid]);

\echo '=== justificativa quando não pode em nenhum dia'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000003',false);
SELECT tst.err(format($$SELECT tst_resp(%L, ARRAY[0,1,2,3,4,5,6], NULL)$$, :'cid'),'justificativa');
SELECT tst.err(format($$SELECT tst_resp(%L, ARRAY[0,1,2,3,4,5,6], 'ab')$$, :'cid'),'justificativa');
SELECT tst.eq('falha nao gravou resposta', (SELECT count(*) FROM consulta_disponibilidade_respostas WHERE membro_id='b0000000-0000-0000-0000-000000000003')::int, 0);
SELECT tst_resp(:'cid', ARRAY[0,1,2,3,4,5,6], 'Viagem até fevereiro');
SELECT tst.eq('com justificativa grava', (SELECT observacao FROM consulta_disponibilidade_destinatarios WHERE consulta_id=:'cid' AND membro_id='b0000000-0000-0000-0000-000000000003'), 'Viagem até fevereiro');
SELECT tst.eq('carla bloqueada em todas as 6 missas', (SELECT cardinality(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000003')::int, 6);
SELECT tst.eq('quem pode em algum dia nao precisa justificar', (SELECT 1 WHERE (SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000004',false)) IS NOT NULL AND tst_resp(:'cid', ARRAY[1,2,3,4,5], NULL) IS NULL), 1);

\echo '=== backfill: consulta já aberta sem vínculo + respostas já dadas'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Outra 6h','hora_inicio','06:30','recorrente',true,
  'prazo_resposta',(now()+interval '3 days')::text,'publico','todos',
  'datas','["2001-01-02","2001-01-03"]'::jsonb,
  'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001'))))->>'id') AS cid2 \gset
SELECT coord_publicar_consulta(:'cid2');
UPDATE consulta_disponibilidade_datas SET missa_padrao_id = NULL WHERE consulta_id=:'cid2';
DELETE FROM missas_padrao WHERE hora_inicio='06:30';
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst_resp(:'cid2', ARRAY[3], NULL);  -- sem vínculo: não mexe em missas_nao_pode_ids
SELECT tst.eq('sem vinculo nao altera bloqueios do beto', (SELECT cardinality(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000002')::int, 1);
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('vincula 2', (coord_vincular_consulta_missas_padrao(:'cid2')->>'vinculadas')::int, 2);
SELECT tst.eq('backfill aplicou resposta do beto (quarta)', (SELECT cardinality(missas_nao_pode_ids) FROM membros WHERE id='b0000000-0000-0000-0000-000000000002')::int, 2);

\echo '=== consulta por datas (não recorrente) não cria missa padrão'
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Pontual','hora_inicio','19:00','prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
  'datas',jsonb_build_array((current_date+5)::text),'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001'))))->>'id') AS cid3 \gset
SELECT coord_publicar_consulta(:'cid3');
SELECT tst.eq('pontual sem missa padrao', (SELECT count(*) FROM missas_padrao WHERE hora_inicio='19:00')::int, 0);
SELECT tst.err(format($$SELECT coord_vincular_consulta_missas_padrao(%L)$$, :'cid3'),'sem data final');

\echo '=== permissões'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SET ROLE authenticated;
SELECT tst.err(format($$SELECT coord_vincular_consulta_missas_padrao(%L)$$, :'cid'),'Sem permissão');
DO $$ BEGIN
  BEGIN PERFORM public._consulta_vincular_missas_padrao(gen_random_uuid()); RAISE EXCEPTION 'FALHOU: helper executou como authenticated';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok helper negado'; END; END $$;
DO $$ BEGIN
  BEGIN PERFORM public._consulta_sincronizar_membro(gen_random_uuid(), gen_random_uuid()); RAISE EXCEPTION 'FALHOU: sync executou como authenticated';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok sync negado'; END; END $$;
RESET ROLE;
\echo 'TODOS OS TESTES DA 251 PASSARAM'
