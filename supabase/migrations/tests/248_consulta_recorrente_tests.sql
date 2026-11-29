-- Testes da migration 248 (consulta recorrente, sem data final). Local e descartável:
--   createdb t248r
--   psql -v ON_ERROR_STOP=1 -d t248r -f tests/246_consultas_disponibilidade_stubs.sql
--   psql -v ON_ERROR_STOP=1 -d t248r -f 246_consultas_disponibilidade.sql
--   psql -v ON_ERROR_STOP=1 -d t248r -f 248_consulta_disponibilidade_recorrente.sql
--   psql -v ON_ERROR_STOP=1 -d t248r -f tests/246_consultas_disponibilidade_concorrencia_seed.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t248r -f tests/248_consulta_recorrente_tests.sql
\set ON_ERROR_STOP on
\set P1 '''10000000-0000-0000-0000-000000000001'''
CREATE SCHEMA tst; GRANT USAGE ON SCHEMA tst TO PUBLIC;
CREATE FUNCTION tst.err(q text, pat text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN others THEN
    IF SQLERRM ILIKE '%'||pat||'%' THEN RETURN 'ok erro esperado: '||SQLERRM; END IF;
    RAISE EXCEPTION 'FALHOU: erro inesperado "%" (esperava "%")', SQLERRM, pat;
  END;
  RAISE EXCEPTION 'FALHOU: deveria dar erro "%" em: %', pat, q;
END $$;
CREATE FUNCTION tst.eq(label text, a anyelement, b anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN IF a IS NOT DISTINCT FROM b THEN RETURN 'ok '||label||' = '||a::text; END IF;
  RAISE EXCEPTION 'FALHOU %: obtido % esperado %', label, a, b; END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA tst TO PUBLIC;

SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
-- seg a sáb (semana de referência 01/01/2001 a 06/01/2001), 2 funções, sem data final
SELECT set_config('t.rec', jsonb_build_object('titulo','Missa das 6h diária','hora_inicio','06:00','recorrente',true,
  'prazo_resposta',(now()+interval '3 days')::text,'publico','todos',
  'datas', '["2001-01-01","2001-01-02","2001-01-03","2001-01-04","2001-01-05","2001-01-06"]'::jsonb,
  'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2),jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000002','quantidade',1)))::text, false);

\echo '=== validações da recorrente'
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.rec')::jsonb || jsonb_build_object('datas', jsonb_build_array((current_date+1)::text))))$$,'dias da semana');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.rec')::jsonb || '{"recorrente":false}'))$$,'Data inválida');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.rec')::jsonb - 'datas'))$$,'ao menos uma data');

\echo '=== cria, publica e lista'
SELECT (coord_salvar_consulta(:P1, NULL, current_setting('t.rec')::jsonb)->>'id') AS cid \gset
SELECT tst.eq('lista: recorrente', (SELECT (x->>'recorrente')::boolean FROM jsonb_array_elements(coord_listar_consultas(:P1)) x WHERE x->>'id'=:'cid'), true);
SELECT tst.eq('publica sem checar datas passadas', (coord_publicar_consulta(:'cid')->>'destinatarios')::int, 4);
SELECT tst.eq('painel: recorrente', (coord_get_painel_consulta(:'cid')->'consulta'->>'recorrente')::boolean, true);
SELECT tst.eq('painel: 6 dias', jsonb_array_length(coord_get_painel_consulta(:'cid')->'datas'), 6);
-- não recorrente continua sem a flag
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Pontual','hora_inicio','19:00','prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
  'datas',jsonb_build_array((current_date+5)::text),'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001'))))->>'id') AS cid2 \gset
SELECT tst.eq('pontual: recorrente=false', (SELECT (x->>'recorrente')::boolean FROM jsonb_array_elements(coord_listar_consultas(:P1)) x WHERE x->>'id'=:'cid2'), false);

\echo '=== membros respondem por dia da semana e função'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('ana ve recorrente', (SELECT (x->>'recorrente')::boolean FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid'), true);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid'),'Responda todas');
SELECT tst.eq('ana responde 6 dias x 2 funcoes', (SELECT 12 WHERE (tst_responder(:'cid') IS NULL)), 12);
SELECT tst.eq('12 respostas da ana', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 12);
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SET ROLE authenticated;
SELECT tst.eq('beto nao ve resposta da ana', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 0);
RESET ROLE;
SELECT tst_responder(:'cid');
SELECT tst.eq('beto 6 respostas (1 funcao)', (SELECT count(*) FROM consulta_disponibilidade_respostas WHERE membro_id='b0000000-0000-0000-0000-000000000002')::int, 6);
SET ROLE authenticated;
SELECT tst.eq('beto so ve as proprias', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 6);
RESET ROLE;

\echo '=== encerrar bloqueia e prazo segue valendo'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.err(format($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001',%L,%L::jsonb)$$, :'cid',
  (jsonb_set(current_setting('t.rec')::jsonb,'{prazo_resposta}',to_jsonb((now()+interval '1 day')::text)))::text),'prorrogado');
SELECT coord_encerrar_consulta(:'cid');
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000003',false);
SELECT tst.err(format($$SELECT tst_responder(%L)$$, :'cid'),'encerrada');
\echo 'TODOS OS TESTES DA 248 PASSARAM'
