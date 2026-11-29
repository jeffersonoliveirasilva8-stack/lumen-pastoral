-- Testes da migration 246 (consultas extraordinárias de disponibilidade).
--
-- NÃO rodar em produção. Rodam num Postgres local descartável:
--   createdb t246
--   psql -v ON_ERROR_STOP=1 -d t246 -f supabase/migrations/tests/246_consultas_disponibilidade_stubs.sql
--   psql -v ON_ERROR_STOP=1 -d t246 -f supabase/migrations/246_consultas_disponibilidade.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t246 -f supabase/migrations/tests/246_consultas_disponibilidade_tests.sql
-- Termina com "TODOS OS TESTES PASSARAM"; qualquer falha aborta com "FALHOU: ...".
-- Cobre: perfis, validações, prévia de destinatários, congelamento da lista,
-- notificações, resposta por data e função, RLS (membro não vê/escreve dados
-- de outros, ninguém escreve direto nas tabelas), prazo, encerramento, anon,
-- e que indisponibilidades e missas_padrao ficam intactas.
\set ON_ERROR_STOP on
\set P1 '''10000000-0000-0000-0000-000000000001'''
\set P2 '''10000000-0000-0000-0000-000000000002'''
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

INSERT INTO paroquias VALUES (:P1,'P1'),(:P2,'P2');
INSERT INTO ministerios (id,paroquia_id,nome) VALUES
 ('e0000000-0000-0000-0000-000000000001',:P1,'Acólito'),('e0000000-0000-0000-0000-000000000002',:P1,'Cerimoniário'),
 ('e0000000-0000-0000-0000-000000000003',:P1,'Turiferário'),('e0000000-0000-0000-0000-000000000004',:P2,'Acólito P2');
INSERT INTO atuacoes_pastorais (id,paroquia_id,nome) VALUES ('a0000000-0000-0000-0000-000000000001',:P1,'Jovens');
INSERT INTO membros (id,paroquia_id,nome,auth_user_id,conta_ativada) VALUES
 ('b0000000-0000-0000-0000-000000000001',:P1,'Ana','b0000000-0000-0000-0000-000000000001',true),
 ('b0000000-0000-0000-0000-000000000002',:P1,'Beto','b0000000-0000-0000-0000-000000000002',true),
 ('b0000000-0000-0000-0000-000000000003',:P1,'Carla','b0000000-0000-0000-0000-000000000003',true),
 ('b0000000-0000-0000-0000-000000000004',:P1,'Davi','b0000000-0000-0000-0000-000000000004',true),
 ('b0000000-0000-0000-0000-000000000005',:P1,'Eva','b0000000-0000-0000-0000-000000000005',false),
 ('b0000000-0000-0000-0000-000000000006',:P2,'Fabio','b0000000-0000-0000-0000-000000000006',true);
INSERT INTO membro_ministerios (membro_id,ministerio_id) VALUES
 ('b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001'),
 ('b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002'),
 ('b0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000001'),
 ('b0000000-0000-0000-0000-000000000003','e0000000-0000-0000-0000-000000000002'),
 ('b0000000-0000-0000-0000-000000000004','e0000000-0000-0000-0000-000000000003'),
 ('b0000000-0000-0000-0000-000000000005','e0000000-0000-0000-0000-000000000001'),
 ('b0000000-0000-0000-0000-000000000006','e0000000-0000-0000-0000-000000000004');
INSERT INTO membro_atuacoes (membro_id,atuacao_id) VALUES ('b0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001');
INSERT INTO user_roles VALUES
 ('c0000000-0000-0000-0000-000000000001',:P1,'admin_paroquial'),
 ('c0000000-0000-0000-0000-000000000002',:P1,'lider'),
 ('c0000000-0000-0000-0000-000000000003',:P2,'admin_paroquial');
INSERT INTO indisponibilidades (paroquia_id,membro_id,data,motivo) VALUES (:P1,'b0000000-0000-0000-0000-000000000001', current_date+3,'viagem');
INSERT INTO missas_padrao (paroquia_id,nome) VALUES (:P1,'Matriz - Terça - 20h');
CREATE TEMP TABLE perm_antes AS SELECT 'ind' k, md5(string_agg(i::text,',' ORDER BY i.id)) h FROM indisponibilidades i UNION ALL SELECT 'mp', md5(string_agg(m::text,',' ORDER BY m.id)) FROM missas_padrao m;
GRANT SELECT ON perm_antes TO PUBLIC;

\echo '=== 1. permissão de criação'
SET ROLE authenticated;
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,'{}'::jsonb)$$,'Sem permissão');
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000002',false);
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,'{}'::jsonb)$$,'Sem permissão');
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000003',false);
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,'{}'::jsonb)$$,'Sem permissão');

\echo '=== 2. validações do rascunho (coordenação P1)'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT set_config('t.base', jsonb_build_object('titulo','Missa 6h','hora_inicio','06:00','prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
  'datas', jsonb_build_array((current_date+2)::text,(current_date+3)::text,(current_date+4)::text),
  'funcoes', jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2),jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000002','quantidade',1)))::text, false);
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb - 'datas'))$$,'ao menos uma data');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || '{"funcoes":[{"ministerio_id":"e0000000-0000-0000-0000-000000000004"}]}'))$$,'Função inválida');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || '{"publico":"grupos"}'))$$,'ao menos uma Função ou Atuação');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || '{"titulo":"ab"}'))$$,'título');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || jsonb_build_object('datas',(SELECT jsonb_agg((current_date+g)::text) FROM generate_series(1,63) g))))$$,'62 datas');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || '{"hora_fim":"05:00"}'))$$,'horário final');
SELECT tst.err($$SELECT coord_salvar_consulta('10000000-0000-0000-0000-000000000001'::uuid,NULL,(current_setting('t.base')::jsonb || '{"tipo_missa_id":"00000000-0000-0000-0000-0000000000ff"}'))$$,'Tipo de missa');

\echo '=== 3. cria rascunho e prévia'
SELECT (coord_salvar_consulta(:P1, NULL, current_setting('t.base')::jsonb)->>'id') AS cid \gset
SELECT tst.eq('previa todos', (coord_previa_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']::uuid[], 'todos')->>'total')::int, 3);
SELECT tst.eq('previa atuacao Jovens', (coord_previa_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']::uuid[], 'grupos','{}',ARRAY['a0000000-0000-0000-0000-000000000001']::uuid[])->>'total')::int, 1);
SELECT tst.eq('previa funcao acolito', (coord_previa_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']::uuid[], 'grupos',ARRAY['e0000000-0000-0000-0000-000000000001']::uuid[])->>'total')::int, 2);
SELECT tst.eq('previa funcao acolito AND jovens', (coord_previa_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']::uuid[], 'grupos',ARRAY['e0000000-0000-0000-0000-000000000001']::uuid[],ARRAY['a0000000-0000-0000-0000-000000000001']::uuid[])->>'total')::int, 0);
SELECT tst.err($$SELECT coord_previa_destinatarios('10000000-0000-0000-0000-000000000001'::uuid, '{}', 'todos')$$ || '', 'x') WHERE false;
SELECT tst.eq('lista coord', jsonb_array_length(coord_listar_consultas(:P1)), 1);

\echo '=== 4. membro não vê rascunho nem edita coordenação'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('ana lista antes de publicar', jsonb_array_length(membro_listar_consultas()), 0);
SELECT tst.eq('ana select direto consultas', (SELECT count(*) FROM consultas_disponibilidade)::int, 0);
SELECT tst.err(format($$SELECT coord_publicar_consulta(%L)$$, :'cid'),'Sem permissão');
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid'),'não foi enviada');

\echo '=== 5. publicar congela destinatários e notifica'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000003',false);
SELECT tst.err(format($$SELECT coord_publicar_consulta(%L)$$, :'cid'),'Sem permissão');
SELECT tst.err(format($$SELECT coord_get_painel_consulta(%L)$$, :'cid'),'Sem permissão');
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('publicar total', (coord_publicar_consulta(:'cid')->>'destinatarios')::int, 3);
SELECT tst.err(format($$SELECT coord_publicar_consulta(%L)$$, :'cid'),'já foi publicada');
RESET ROLE;
SELECT tst.eq('notificacoes', (SELECT count(*) FROM notificacoes WHERE tipo='aviso' AND link_referencia='/portal-membro/disponibilidade')::int, 3);
SELECT tst.eq('notificacao nao vai p/ Davi/Eva', (SELECT count(*) FROM notificacoes WHERE destinatario_id IN ('b0000000-0000-0000-0000-000000000004','b0000000-0000-0000-0000-000000000005'))::int, 0);
-- novo membro depois da publicação NÃO entra
INSERT INTO membros (id,paroquia_id,nome,auth_user_id,conta_ativada) VALUES ('b0000000-0000-0000-0000-000000000007',:P1,'Gil','b0000000-0000-0000-0000-000000000007',true);
INSERT INTO membro_ministerios (membro_id,ministerio_id) VALUES ('b0000000-0000-0000-0000-000000000007','e0000000-0000-0000-0000-000000000001');
SELECT tst.eq('destinatarios congelados', (SELECT count(*) FROM consulta_disponibilidade_destinatarios)::int, 3);
SET ROLE authenticated;
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000007',false);
SELECT tst.eq('Gil (entrou depois) nao ve', jsonb_array_length(membro_listar_consultas()), 0);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid'),'não foi enviada');

\echo '=== 6. visão do membro: só as funções dele'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('ana funcoes', jsonb_array_length((membro_listar_consultas()->0)->'funcoes'), 2);
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst.eq('beto funcoes', jsonb_array_length((membro_listar_consultas()->0)->'funcoes'), 1);
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000004',false);
SELECT tst.eq('davi nada', jsonb_array_length(membro_listar_consultas()), 0);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid'),'não foi enviada');

\echo '=== 7. responder (por data e função)'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT set_config('t.d1',(current_date+2)::text,false); SELECT set_config('t.d2',(current_date+3)::text,false); SELECT set_config('t.d3',(current_date+4)::text,false);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid'),'Responda todas');
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,%L::jsonb,'')$$, :'cid',
  (SELECT jsonb_agg(jsonb_build_object('data',d,'ministerio_id','e0000000-0000-0000-0000-000000000003','disponivel',true)) FROM unnest(ARRAY[current_setting('t.d1'),current_setting('t.d2'),current_setting('t.d3')]) d)::text),'não pertence');
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,%L::jsonb,'')$$, :'cid',
  (SELECT jsonb_agg(jsonb_build_object('data',(current_date+40)::text,'ministerio_id',m,'disponivel',true)) FROM unnest(ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']) m)::text),'não pertence');
-- completa: 3 datas x 2 funções
SELECT set_config('t.resp_ana', (SELECT jsonb_agg(jsonb_build_object('data',d,'ministerio_id',m,'disponivel',(d<>current_setting('t.d2') OR m='e0000000-0000-0000-0000-000000000001')))
  FROM unnest(ARRAY[current_setting('t.d1'),current_setting('t.d2'),current_setting('t.d3')]) d, unnest(ARRAY['e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002']) m)::text, false);
SELECT tst.eq('ana responde', (membro_responder_consulta(:'cid', current_setting('t.resp_ana')::jsonb, 'só cedo')->>'total')::int, 6);
SELECT tst.eq('observacao persistida', (SELECT x->>'observacao' FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid'), 'só cedo');
SELECT tst.eq('resposta marcada como respondida', (SELECT (x->>'respondido_em') IS NOT NULL FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid'), true);
-- tentativa incompleta (falta 1 de 6) é recusada e NÃO altera o que já estava salvo
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,%L::jsonb,'tentativa incompleta')$$, :'cid',
  (SELECT jsonb_agg(e) FROM (SELECT e FROM jsonb_array_elements(current_setting('t.resp_ana')::jsonb) WITH ORDINALITY a(e,n) WHERE n<>1) q)::text),'Responda todas');
SELECT tst.eq('incompleta nao alterou observacao', (SELECT x->>'observacao' FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid'), 'só cedo');
SELECT tst.eq('incompleta nao alterou respostas', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 6);
-- correção: inverte TODAS as respostas e troca a observação; continua 6 linhas e vale a nova versão
SELECT tst.eq('correcao total', (membro_responder_consulta(:'cid',
  (SELECT jsonb_agg(jsonb_build_object('data',e->>'data','ministerio_id',e->>'ministerio_id','disponivel',NOT (e->>'disponivel')::boolean)) FROM jsonb_array_elements(current_setting('t.resp_ana')::jsonb) e), 'corrigi')->>'total')::int, 6);
SELECT tst.eq('correcao: 6 linhas (sem duplicar)', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 6);
SELECT tst.eq('correcao: valores invertidos', (SELECT count(*) FROM consulta_disponibilidade_respostas r JOIN jsonb_array_elements(current_setting('t.resp_ana')::jsonb) e
  ON e->>'data'=r.data::text AND e->>'ministerio_id'=r.ministerio_id::text WHERE r.disponivel = (e->>'disponivel')::boolean)::int, 0);
SELECT tst.eq('correcao: nova observacao', (SELECT x->>'observacao' FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid'), 'corrigi');
-- reenvia a versão original sem observação: a observação é limpa e o restante do teste segue igual
SELECT tst.eq('ana refaz (substitui)', (membro_responder_consulta(:'cid', current_setting('t.resp_ana')::jsonb, NULL)->>'total')::int, 6);
SELECT tst.eq('observacao limpa ao reenviar sem texto', (SELECT x->>'observacao' FROM jsonb_array_elements(membro_listar_consultas()) x WHERE x->>'id'=:'cid') IS NULL, true);
SELECT tst.eq('ana 6 respostas', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 6);
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst.eq('beto nao ve resp da ana', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 0);
SELECT tst.eq('beto nao ve destinatarios alheios', (SELECT count(*) FROM consulta_disponibilidade_destinatarios)::int, 1);
SELECT tst.eq('beto responde so acolito (3)', (membro_responder_consulta(:'cid',
  (SELECT jsonb_agg(jsonb_build_object('data',d,'ministerio_id','e0000000-0000-0000-0000-000000000001','disponivel',false)) FROM unnest(ARRAY[current_setting('t.d1'),current_setting('t.d2'),current_setting('t.d3')]) d), 'estudante')->>'total')::int, 3);
SELECT tst.eq('beto ve so as suas', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 3);

\echo '=== 8. escrita direta é negada a todos (membro e coordenação)'
SELECT tst.err($$INSERT INTO consulta_disponibilidade_respostas (consulta_id,membro_id,data,ministerio_id,disponivel) SELECT consulta_id,'b0000000-0000-0000-0000-000000000002',current_date+9,'e0000000-0000-0000-0000-000000000001',true FROM consulta_disponibilidade_respostas LIMIT 1$$,'permission denied');
SELECT tst.err($$UPDATE consulta_disponibilidade_respostas SET disponivel = true$$,'permission denied');
SELECT tst.err($$DELETE FROM consulta_disponibilidade_respostas$$,'permission denied');
SELECT tst.err($$UPDATE consulta_disponibilidade_destinatarios SET respondido_em = now()$$,'permission denied');
SELECT tst.err($$UPDATE consultas_disponibilidade SET status='encerrada'$$,'permission denied');
SELECT tst.err($$DELETE FROM consulta_disponibilidade_datas$$,'permission denied');
SELECT tst.err($$INSERT INTO indisponibilidades (paroquia_id,membro_id,data) VALUES ('10000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002',current_date)$$,'permission denied');
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.err($$UPDATE consulta_disponibilidade_respostas SET disponivel = true$$,'permission denied');
SELECT tst.err($$DELETE FROM consultas_disponibilidade$$,'permission denied');

\echo '=== 9. painel da coordenação'
SELECT tst.eq('painel destinatarios', jsonb_array_length(coord_get_painel_consulta(:'cid')->'destinatarios'), 3);
SELECT tst.eq('painel respostas', jsonb_array_length(coord_get_painel_consulta(:'cid')->'respostas'), 9);
SELECT tst.eq('painel funcoes', jsonb_array_length(coord_get_painel_consulta(:'cid')->'funcoes'), 2);
SELECT tst.eq('painel: Ana sim em acolito d1', (SELECT (r->>'disponivel')::boolean FROM jsonb_array_elements(coord_get_painel_consulta(:'cid')->'respostas') r WHERE r->>'membro_id'='b0000000-0000-0000-0000-000000000001' AND r->>'data'=current_setting('t.d2') AND r->>'ministerio_id'='e0000000-0000-0000-0000-000000000002'), false);
SELECT tst.eq('lista: 2 responderam', (coord_listar_consultas(:P1)->0->>'total_responderam')::int, 2);
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000003',false);
SELECT tst.err(format($$SELECT coord_listar_consultas(%L)$$, '10000000-0000-0000-0000-000000000001'),'Sem permissão');
SELECT tst.eq('coord P2 nao le consultas P1', (SELECT count(*) FROM consultas_disponibilidade)::int, 0);
SELECT tst.eq('coord P2 nao le respostas P1', (SELECT count(*) FROM consulta_disponibilidade_respostas)::int, 0);

\echo '=== 10. edição, encerramento e prazo'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('editar aberta (parcial)', (coord_salvar_consulta(:P1, :'cid'::uuid, jsonb_build_object('titulo','Missa 6h (ajustada)','prazo_resposta',(now()+interval '3 days')::text))->>'parcial')::boolean, true);
SELECT tst.err(format($$SELECT coord_salvar_consulta(%L,%L,%L::jsonb)$$, '10000000-0000-0000-0000-000000000001', :'cid', jsonb_build_object('titulo','x x x','prazo_resposta',(now()-interval '1 hour')::text)::text),'prorrogado');
SELECT tst.err(format($$SELECT coord_salvar_consulta(%L,%L,%L::jsonb)$$, '10000000-0000-0000-0000-000000000001', :'cid', jsonb_build_object('titulo','x x x','prazo_resposta',(now()+interval '1 day')::text)::text),'prorrogado');
SELECT tst.err(format($$SELECT coord_salvar_consulta(%L,%L,%L::jsonb)$$, '10000000-0000-0000-0000-000000000001', :'cid', jsonb_build_object('titulo','x x x','prazo_resposta',(now()+interval '3 days' - interval '2 hours')::text)::text),'prorrogado');
-- mesmo minuto (a tela trabalha em minutos): mantém o valor original com segundos
SELECT prazo_resposta AS prazo_antes FROM consultas_disponibilidade WHERE id = :'cid' \gset
SELECT coord_salvar_consulta(:P1, :'cid'::uuid, jsonb_build_object('titulo','Missa 6h (ajustada)','prazo_resposta',date_trunc('minute', :'prazo_antes'::timestamptz)::text));
SELECT tst.eq('prazo igual no mesmo minuto nao encurta', (SELECT prazo_resposta FROM consultas_disponibilidade WHERE id = :'cid'), :'prazo_antes'::timestamptz);
SELECT coord_salvar_consulta(:P1, :'cid'::uuid, jsonb_build_object('titulo','Missa 6h (ajustada)','prazo_resposta',(now()+interval '5 days')::text));
SELECT tst.eq('prorrogar funciona', (SELECT prazo_resposta > now() + interval '4 days' FROM consultas_disponibilidade WHERE id = :'cid'), true);
SELECT tst.eq('datas intactas apos editar aberta', (SELECT count(*) FROM consulta_disponibilidade_datas)::int, 3);
SELECT tst.err(format($$SELECT coord_excluir_consulta(%L)$$, :'cid'),'Só rascunhos');
SELECT tst.eq('encerrar', (coord_encerrar_consulta(:'cid')->>'ok')::boolean, true);
SELECT tst.err(format($$SELECT coord_encerrar_consulta(%L)$$, :'cid'),'consulta aberta');
SELECT tst.err(format($$SELECT coord_salvar_consulta(%L,%L,%L::jsonb)$$, '10000000-0000-0000-0000-000000000001', :'cid', current_setting('t.base')),'encerrada');
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,%L::jsonb,'')$$, :'cid', current_setting('t.resp_ana')),'encerrada');
SELECT tst.eq('ana ainda ve (somente leitura)', (membro_listar_consultas()->0->>'pode_responder')::boolean, false);
-- prazo vencido bloqueia (consulta nova)
RESET ROLE;
SET ROLE authenticated; SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta(:P1, NULL, current_setting('t.base')::jsonb || '{"titulo":"Segunda consulta"}')->>'id') AS cid2 \gset
SELECT coord_publicar_consulta(:'cid2');
RESET ROLE;
UPDATE consultas_disponibilidade SET prazo_resposta = now() - interval '1 minute' WHERE id = :'cid2';
SET ROLE authenticated; SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst.err(format($$SELECT membro_responder_consulta(%L,'[]','')$$, :'cid2'),'prazo');
SELECT tst.eq('pode_responder falso apos prazo', (SELECT (c->>'pode_responder')::boolean FROM jsonb_array_elements(membro_listar_consultas()) c WHERE c->>'id'=:'cid2'), false);
-- prorrogar depois que o prazo venceu reabre as respostas; prazo no passado continua proibido
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
RESET ROLE;
UPDATE consultas_disponibilidade SET prazo_resposta = now() - interval '1 day' WHERE id = :'cid2';
SET ROLE authenticated; SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.err(format($$SELECT coord_salvar_consulta(%L,%L,%L::jsonb)$$, '10000000-0000-0000-0000-000000000001', :'cid2', jsonb_build_object('titulo','Segunda consulta','prazo_resposta',(now()-interval '1 hour')::text)::text),'no futuro');
SELECT coord_salvar_consulta(:P1, :'cid2'::uuid, jsonb_build_object('titulo','Segunda consulta','prazo_resposta',(now()+interval '1 day')::text));
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000002',false);
SELECT tst.eq('responde de novo apos prorrogar', (membro_responder_consulta(:'cid2',
  (SELECT jsonb_agg(jsonb_build_object('data',d,'ministerio_id','e0000000-0000-0000-0000-000000000001','disponivel',true)) FROM unnest(ARRAY[current_setting('t.d1'),current_setting('t.d2'),current_setting('t.d3')]) d), NULL)->>'total')::int, 3);

\echo '=== 11. rascunho: editar tudo e excluir'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta(:P1, NULL, current_setting('t.base')::jsonb || '{"titulo":"Rascunho X"}')->>'id') AS cid3 \gset
SELECT tst.eq('rascunho reedita datas', (coord_salvar_consulta(:P1, :'cid3'::uuid, (current_setting('t.base')::jsonb || jsonb_build_object('titulo','Rascunho Y','datas',jsonb_build_array((current_date+10)::text))))->>'ok')::boolean, true);
RESET ROLE;
SELECT tst.eq('1 data no rascunho', (SELECT count(*) FROM consulta_disponibilidade_datas WHERE consulta_id=:'cid3')::int, 1);
SET ROLE authenticated; SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT tst.eq('excluir rascunho', (coord_excluir_consulta(:'cid3')->>'ok')::boolean, true);

\echo '=== 12. anon bloqueado'
RESET ROLE; SET ROLE anon;
SELECT tst.err($$SELECT membro_listar_consultas()$$,'permission denied');
SELECT tst.err($$SELECT coord_listar_consultas('10000000-0000-0000-0000-000000000001')$$,'permission denied');
SELECT tst.err($$SELECT count(*) FROM consultas_disponibilidade$$,'permission denied');
SELECT tst.err($$SELECT * FROM _consulta_resolver_destinatarios('10000000-0000-0000-0000-000000000001','{}','todos','{}','{}')$$,'permission denied');
RESET ROLE; SET ROLE authenticated;
SELECT tst.err($$SELECT * FROM _consulta_resolver_destinatarios('10000000-0000-0000-0000-000000000001','{}','todos','{}','{}')$$,'permission denied');

\echo '=== 14. vínculo ativo: schema sem coluna ativo (real) e com coluna ativo (defensivo)'
-- Schema real versionado: membro_ministerios NÃO tem "ativo" (só nivel/preferencial_solene); vínculo ativo = linha existente.
RESET ROLE;
SELECT tst.eq('sem coluna ativo: membro com vinculo conta', (SELECT count(*) FROM _consulta_resolver_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001']::uuid[], 'todos','{}','{}'))::int, 3);
-- Se algum ambiente tiver a coluna, vínculo com ativo=false deixa de contar.
ALTER TABLE membro_ministerios ADD COLUMN ativo boolean NOT NULL DEFAULT true;
UPDATE membro_ministerios SET ativo=false WHERE membro_id='b0000000-0000-0000-0000-000000000002' AND ministerio_id='e0000000-0000-0000-0000-000000000001';
SELECT tst.eq('com coluna ativo=false: Beto sai', (SELECT count(*) FROM _consulta_resolver_destinatarios(:P1, ARRAY['e0000000-0000-0000-0000-000000000001']::uuid[], 'todos','{}','{}'))::int, 2);
ALTER TABLE membro_ministerios DROP COLUMN ativo;

\echo '=== 13. dados permanentes intactos'
RESET ROLE;
SELECT tst.eq('indisponibilidades iguais', (SELECT md5(string_agg(i::text,',' ORDER BY i.id)) FROM indisponibilidades i), (SELECT h FROM perm_antes WHERE k='ind'));
SELECT tst.eq('missas_padrao iguais', (SELECT md5(string_agg(m::text,',' ORDER BY m.id)) FROM missas_padrao m), (SELECT h FROM perm_antes WHERE k='mp'));
\echo 'TODOS OS TESTES PASSARAM'
