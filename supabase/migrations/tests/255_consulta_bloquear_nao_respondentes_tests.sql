-- Testes da migration 255 (não respondeu = não pode). Local e descartável.
--   Cadeia: igual à dos testes da 251 (stubs, 246, 248, seed, stubs de canais, 249, stubs de missas + membro_missa_restricoes, 251, 252, missa existente), depois a 255.
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t255 -f tests/255_consulta_bloquear_nao_respondentes_tests.sql
\set ON_ERROR_STOP on
\set P1 '''10000000-0000-0000-0000-000000000001'''
CREATE SCHEMA tst; GRANT USAGE ON SCHEMA tst TO PUBLIC;
CREATE FUNCTION tst.eq(label text, a anyelement, b anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN IF a IS NOT DISTINCT FROM b THEN RETURN 'ok '||label||' = '||a::text; END IF;
  RAISE EXCEPTION 'FALHOU %: obtido % esperado %', label, a, b; END $$;
CREATE FUNCTION public.tst_resp(p_consulta uuid, p_nao int[], p_obs text) RETURNS void LANGUAGE sql AS $$
  SELECT membro_responder_consulta(p_consulta,
    (SELECT jsonb_agg(jsonb_build_object('data',d.data,'ministerio_id',f.ministerio_id,'disponivel', NOT (EXTRACT(dow FROM d.data)::int = ANY (p_nao))))
       FROM consulta_disponibilidade_datas d CROSS JOIN consulta_disponibilidade_funcoes f
      WHERE d.consulta_id=p_consulta AND f.consulta_id=p_consulta
        AND f.ministerio_id IN (SELECT unnest(ministerio_ids) FROM consulta_disponibilidade_destinatarios
                                 WHERE consulta_id=p_consulta AND membro_id=_portal_membro_id())),
    p_obs);
$$;
CREATE FUNCTION tst.restr(m uuid) RETURNS int LANGUAGE sql AS $$ SELECT count(*)::int FROM membro_missa_restricoes WHERE membro_id = m $$;

SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Missa das 6h','hora_inicio','06:00','hora_fim','07:00','local','Matriz','recorrente',true,
  'prazo_resposta',(now()+interval '3 days')::text,'publico','todos',
  'datas','["2001-01-01","2001-01-02","2001-01-03","2001-01-04","2001-01-05","2001-01-06"]'::jsonb,
  'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2),jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000002'))))->>'id') AS cid \gset
SELECT coord_publicar_consulta(:'cid');
SELECT count(*) AS ndest FROM consulta_disponibilidade_destinatarios WHERE consulta_id=:'cid' \gset

\echo '=== publicar bloqueia todos os convidados nas 6 missas'
SELECT tst.eq('restricoes = convidados x 6', (SELECT count(*) FROM membro_missa_restricoes)::int, :ndest * 6);
SELECT tst.eq('ana bloqueada em 6', tst.restr('b0000000-0000-0000-0000-000000000001'), 6);

\echo '=== responder libera/bloqueia (tabela do motor)'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000001',false);
SELECT tst_resp(:'cid', ARRAY[2,6], NULL);
SELECT tst.eq('ana: so terca e sabado bloqueadas', tst.restr('b0000000-0000-0000-0000-000000000001'), 2);
SELECT tst.eq('ana bloqueada na terca e sabado', (SELECT count(*) FROM membro_missa_restricoes r JOIN consulta_disponibilidade_datas d ON d.missa_padrao_id=r.missa_padrao_id WHERE r.membro_id='b0000000-0000-0000-0000-000000000001' AND d.consulta_id=:'cid' AND d.data IN ('2001-01-02','2001-01-06'))::int, 2);
SELECT tst_resp(:'cid', ARRAY[6], NULL);
SELECT tst.eq('refazer libera a terca', tst.restr('b0000000-0000-0000-0000-000000000001'), 1);
SELECT tst.eq('outros pendentes seguem bloqueados', tst.restr('b0000000-0000-0000-0000-000000000003'), 6);

\echo '=== sincronizar de novo é idempotente e não desbloqueia pendentes'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT coord_vincular_consulta_missas_padrao(:'cid');
SELECT coord_vincular_consulta_missas_padrao(:'cid');
SELECT tst.eq('total estavel', (SELECT count(*) FROM membro_missa_restricoes)::int, (:ndest - 1) * 6 + 1);
SELECT tst.eq('ana segue com 1', tst.restr('b0000000-0000-0000-0000-000000000001'), 1);

\echo '=== quem responde depois da geração é liberado na proxima sincronização/resposta'
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000003',false);
SELECT tst_resp(:'cid', ARRAY[1], NULL);
SELECT tst.eq('carla liberada exceto segunda', tst.restr('b0000000-0000-0000-0000-000000000003'), 1);
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT coord_vincular_consulta_missas_padrao(:'cid');
SELECT tst.eq('sync nao rebloqueia quem respondeu', tst.restr('b0000000-0000-0000-0000-000000000003'), 1);

\echo '=== bloqueio manual de outra missa preservado'
INSERT INTO missas_padrao (id, paroquia_id, nome, dia_semana, hora_inicio) VALUES ('a0000000-0000-0000-0000-0000000000ff','10000000-0000-0000-0000-000000000001','Outra',0,'10:00');
INSERT INTO membro_missa_restricoes (membro_id, missa_padrao_id) VALUES ('b0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-0000000000ff');
SELECT coord_vincular_consulta_missas_padrao(:'cid');
SELECT set_config('test.uid','b0000000-0000-0000-0000-000000000003',false);
SELECT tst_resp(:'cid', ARRAY[2], NULL);
SELECT tst.eq('manual preservado', (SELECT count(*) FROM membro_missa_restricoes WHERE membro_id='b0000000-0000-0000-0000-000000000003' AND missa_padrao_id='a0000000-0000-0000-0000-0000000000ff')::int, 1);

\echo '=== consulta nao recorrente nao bloqueia ninguem'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT count(*) AS antes FROM membro_missa_restricoes \gset
SELECT (coord_salvar_consulta(:P1, NULL, jsonb_build_object('titulo','Pontual','hora_inicio','19:00','prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
  'datas',jsonb_build_array((current_date+5)::text),'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001'))))->>'id') AS cid3 \gset
SELECT coord_publicar_consulta(:'cid3');
SELECT tst.eq('sem novas restricoes', (SELECT count(*) FROM membro_missa_restricoes)::int, :antes);

\echo '=== permissões'
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN PERFORM public._consulta_bloquear_pendentes(gen_random_uuid()); RAISE EXCEPTION 'FALHOU: helper executou como authenticated';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok helper negado'; END; END $$;
RESET ROLE;
\echo 'TODOS OS TESTES DA 255 PASSARAM'
