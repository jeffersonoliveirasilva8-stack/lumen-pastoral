-- Testes da migration 260. Local e descartável:
--   createdb t260; psql -d t260 -f tests/260_todos_paramentados_stubs.sql -f 260_todos_paramentados_convocacao.sql
--   psql -q -t -A -d t260 -f tests/260_todos_paramentados_tests.sql
\set ON_ERROR_STOP on
CREATE FUNCTION eq(label text, a anyelement, b anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN IF a IS NOT DISTINCT FROM b THEN RETURN 'ok '||label; END IF; RAISE EXCEPTION 'FALHOU %: obtido % esperado %', label, a, b; END $$;
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000c5',false);
SELECT eq('membro comum sem permissao', coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e1')->>'error', 'sem_permissao');
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000c1',false);
SELECT eq('escala sem paramentados', coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e2')->>'error', 'escala_sem_todos_paramentados');
SELECT eq('rascunho nao', coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e3')->>'error', 'escala_nao_publicada');
SELECT coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e1') AS r \gset
\echo :r
SELECT eq('convocados = 4 ativos', (:'r'::jsonb->>'convocados')::int, 4);
SELECT eq('whatsapp so opt-in+telefone ativos (2)', (SELECT count(*) FROM whatsapp_outbox)::int, 2);
SELECT eq('notificacoes 4', (SELECT count(*) FROM notificacoes WHERE link_referencia='/portal-membro/eventos')::int, 4);
SELECT eq('evento 1h antes', (SELECT to_char(data_inicio,'HH24:MI') FROM formacoes_eventos WHERE escala_id='00000000-0000-0000-0000-0000000000e1'), '19:00');
SELECT eq('presencas 4', (SELECT count(*) FROM presencas_eventos)::int, 4);
SELECT eq('msg', (SELECT payload->'context'->>'mensagem' LIKE '%Natal em 24/12/2026 às 20:00%' FROM whatsapp_outbox LIMIT 1), true);
SELECT eq('nome', (SELECT payload->'context'->>'nome_membro' FROM whatsapp_outbox WHERE membro_id='00000000-0000-0000-0000-000000000002'), 'Ana');
SELECT eq('2a chamada nao reenvia', (coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e1')->>'ja_convocado')::bool, true);
SELECT eq('notificacoes ainda 4', (SELECT count(*) FROM notificacoes)::int, 4);
-- evento pre-existente (criado pela tela) é reaproveitado
UPDATE escalas SET status='publicada' WHERE id='00000000-0000-0000-0000-0000000000e3';
INSERT INTO formacoes_eventos (paroquia_id,titulo,tipo,data_inicio,escala_id) VALUES ('00000000-0000-0000-0000-00000000000a','Rascunho','formacao','2026-12-25 09:00','00000000-0000-0000-0000-0000000000e3');
INSERT INTO presencas_eventos (evento_id, membro_id) SELECT id, '00000000-0000-0000-0000-000000000002' FROM formacoes_eventos WHERE escala_id='00000000-0000-0000-0000-0000000000e3';
SELECT eq('reaproveita evento', (coord_convocar_todos_paramentados('00000000-0000-0000-0000-0000000000e3')->>'convocados')::int, 4);
SELECT eq('1 evento so', (SELECT count(*) FROM formacoes_eventos WHERE escala_id='00000000-0000-0000-0000-0000000000e3')::int, 1);
SELECT eq('sem presenca duplicada', (SELECT count(*) FROM presencas_eventos pe JOIN formacoes_eventos fe ON fe.id=pe.evento_id WHERE fe.escala_id='00000000-0000-0000-0000-0000000000e3')::int, 4);
\echo TODOS OK
