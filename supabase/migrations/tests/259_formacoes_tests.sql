-- Testes da migration 259 (rodar depois de 259_formacoes_stubs.sql e da migration).
\set ON_ERROR_STOP on
INSERT INTO paroquias VALUES ('11111111-1111-1111-1111-111111111111','P1'),('22222222-2222-2222-2222-222222222222','P2');
INSERT INTO auth.users VALUES ('aaaaaaaa-0000-0000-0000-000000000001'),('aaaaaaaa-0000-0000-0000-000000000002'),('aaaaaaaa-0000-0000-0000-000000000003');
-- coord (P1), membro (P1, sem papel), coord de outra paróquia (P2)
INSERT INTO profiles VALUES ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Jeff'),
                            ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Membro'),
                            ('aaaaaaaa-0000-0000-0000-000000000003','22222222-2222-2222-2222-222222222222','Outro');
INSERT INTO user_roles VALUES ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','coordenador'),
                              ('aaaaaaaa-0000-0000-0000-000000000003','22222222-2222-2222-2222-222222222222','admin_paroquial');
INSERT INTO membros (id, paroquia_id, nome, auth_user_id) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Ana','aaaaaaaa-0000-0000-0000-000000000002'),
 ('bbbbbbbb-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Beto',NULL),
 ('bbbbbbbb-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','Carla',NULL);
-- F1 antiga, F2 mais recente, S solenidade automática (escala_id), R reunião, FUT futura
INSERT INTO formacoes_eventos (id, paroquia_id, titulo, tipo, data_inicio, escala_id) VALUES
 ('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','F1','formacao', now()-interval '60 days', NULL),
 ('cccccccc-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','F2','formacao', now()-interval '5 days', NULL),
 ('cccccccc-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','Solene','formacao', now()-interval '1 days', gen_random_uuid()),
 ('cccccccc-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','Reunião','reuniao', now()-interval '2 days', NULL),
 ('cccccccc-0000-0000-0000-000000000005','11111111-1111-1111-1111-111111111111','Futura','formacao', now()+interval '5 days', NULL);
INSERT INTO presencas_eventos (evento_id, membro_id, presente) VALUES
 ('cccccccc-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000001', true),
 ('cccccccc-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002', true),
 ('cccccccc-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000001', true),
 ('cccccccc-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002', NULL),
 ('cccccccc-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000003', false),
 ('cccccccc-0000-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000003', true),
 ('cccccccc-0000-0000-0000-000000000004','bbbbbbbb-0000-0000-0000-000000000003', true);

CREATE TEMP TABLE r (n serial, caso text, ok bool, detalhe text);
GRANT ALL ON r TO authenticated; GRANT USAGE ON SEQUENCE r_n_seq TO authenticated;

SET ROLE authenticated;

-- 1. Sem nada confirmado → nenhuma "última formação"
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '1 sem confirmação: nula', formacao_ultima_confirmada('11111111-1111-1111-1111-111111111111') IS NULL, '';

-- 2. Membro comum não confirma lista
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
INSERT INTO r(caso, ok, detalhe) SELECT '2 membro sem permissão', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000001')->>'error') = 'sem_permissao', '';
-- 3. Coordenador de outra paróquia não confirma
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000003';
INSERT INTO r(caso, ok, detalhe) SELECT '3 outra paróquia', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000001')->>'error') = 'sem_permissao', '';
-- 4. Membro tenta "confirmar" direto na tabela → trigger ignora
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
UPDATE formacoes_eventos SET presenca_confirmada_em = now(), conteudo_aplicado = 'hack' WHERE id = 'cccccccc-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '4 update direto não confirma', presenca_confirmada_em IS NULL AND conteudo_aplicado IS NULL, coalesce(conteudo_aplicado,'') FROM formacoes_eventos WHERE id = 'cccccccc-0000-0000-0000-000000000001';

-- 5. Coordenador: futura recusada, F2 com pendente recusada, F1 confirmada
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '5a futura', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000005')->>'error') = 'evento_futuro', '';
INSERT INTO r(caso, ok, detalhe) SELECT '5b pendente', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000002')->>'pendentes') = '1', '';
INSERT INTO r(caso, ok, detalhe) SELECT '5c F1 confirmada', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000001')->>'success') = 'true', '';
INSERT INTO r(caso, ok, detalhe) SELECT '5d confirmada_por', presenca_confirmada_por = 'aaaaaaaa-0000-0000-0000-000000000001', '' FROM formacoes_eventos WHERE id = 'cccccccc-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '6 última = F1', formacao_ultima_confirmada('11111111-1111-1111-1111-111111111111') = 'cccccccc-0000-0000-0000-000000000001', '';

-- 7. Coordenador completa F2 (Beto ausente) e confirma; Solene e Reunião não contam
UPDATE presencas_eventos SET presente = false WHERE evento_id = 'cccccccc-0000-0000-0000-000000000002' AND presente IS NULL;
INSERT INTO r(caso, ok, detalhe) SELECT '7a F2 confirmada', (formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000002')->>'success') = 'true', '';
INSERT INTO r(caso, ok, detalhe) SELECT '7b última = F2', formacao_ultima_confirmada('11111111-1111-1111-1111-111111111111') = 'cccccccc-0000-0000-0000-000000000002', '';
INSERT INTO r(caso, ok, detalhe) SELECT '7c presentes = só Ana', array_agg(membro_id ORDER BY membro_id) = ARRAY['bbbbbbbb-0000-0000-0000-000000000001'::uuid], array_agg(membro_id)::text
  FROM formacao_ultima_confirmada_presentes('11111111-1111-1111-1111-111111111111');

-- 8. Lista confirmada: membro não altera a própria presença; coordenador altera
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
DO $$ BEGIN
  UPDATE presencas_eventos SET presente = true WHERE evento_id = 'cccccccc-0000-0000-0000-000000000002' AND membro_id = 'bbbbbbbb-0000-0000-0000-000000000003';
  INSERT INTO r(caso, ok, detalhe) VALUES ('8a membro bloqueado', false, 'update passou');
EXCEPTION WHEN raise_exception THEN
  INSERT INTO r(caso, ok, detalhe) VALUES ('8a membro bloqueado', true, SQLERRM);
END $$;
DO $$ BEGIN
  INSERT INTO presencas_eventos (evento_id, membro_id, presente) VALUES ('cccccccc-0000-0000-0000-000000000002', gen_random_uuid(), true);
  INSERT INTO r(caso, ok, detalhe) VALUES ('8b insert bloqueado', false, 'insert passou');
EXCEPTION WHEN raise_exception THEN
  INSERT INTO r(caso, ok, detalhe) VALUES ('8b insert bloqueado', true, '');
END $$;
-- membro ainda altera presença em evento não confirmado (Futura)
INSERT INTO presencas_eventos (evento_id, membro_id, presente, confirmado_pelo_membro) VALUES ('cccccccc-0000-0000-0000-000000000005','bbbbbbbb-0000-0000-0000-000000000001', NULL, true);
INSERT INTO r(caso, ok, detalhe) SELECT '8c membro confirma evento aberto', true, '';
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
UPDATE presencas_eventos SET presente = true WHERE evento_id = 'cccccccc-0000-0000-0000-000000000002' AND membro_id = 'bbbbbbbb-0000-0000-0000-000000000002';
INSERT INTO r(caso, ok, detalhe) SELECT '8d coord corrige após confirmar', count(*) = 2, '' FROM formacao_ultima_confirmada_presentes('11111111-1111-1111-1111-111111111111');

-- 9. Conteúdo aplicado
INSERT INTO r(caso, ok, detalhe) SELECT '9a salvar conteúdo', (formacao_salvar_conteudo_aplicado('cccccccc-0000-0000-0000-000000000002', '  Liturgia das Horas  ')->>'success') = 'true', '';
INSERT INTO r(caso, ok, detalhe) SELECT '9b trim + autor', conteudo_aplicado = 'Liturgia das Horas' AND conteudo_aplicado_por = 'aaaaaaaa-0000-0000-0000-000000000001', '' FROM formacoes_eventos WHERE id = 'cccccccc-0000-0000-0000-000000000002';
-- edição normal do evento pelo coordenador não apaga confirmação/conteúdo
UPDATE formacoes_eventos SET titulo = 'F2 editada' WHERE id = 'cccccccc-0000-0000-0000-000000000002';
INSERT INTO r(caso, ok, detalhe) SELECT '9c edição preserva', presenca_confirmada_em IS NOT NULL AND conteudo_aplicado IS NOT NULL, '' FROM formacoes_eventos WHERE id = 'cccccccc-0000-0000-0000-000000000002';
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
INSERT INTO r(caso, ok, detalhe) SELECT '9d membro não salva conteúdo', (formacao_salvar_conteudo_aplicado('cccccccc-0000-0000-0000-000000000002', 'x')->>'error') = 'sem_permissao', '';

-- 10. Reabrir
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '10a reabrir F2', (formacao_reabrir_presenca('cccccccc-0000-0000-0000-000000000002')->>'success') = 'true', '';
INSERT INTO r(caso, ok, detalhe) SELECT '10b última volta p/ F1', formacao_ultima_confirmada('11111111-1111-1111-1111-111111111111') = 'cccccccc-0000-0000-0000-000000000001', '';

-- 11. Storage: coord sobe na própria paróquia; membro e outra paróquia não; membro lê
INSERT INTO storage.objects (bucket_id, name) VALUES ('formacoes-materiais', '11111111-1111-1111-1111-111111111111/cccccccc-0000-0000-0000-000000000002/x-a.pdf');
INSERT INTO r(caso, ok, detalhe) SELECT '11a coord sobe', true, '';
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
DO $$ BEGIN
  INSERT INTO storage.objects (bucket_id, name) VALUES ('formacoes-materiais', '11111111-1111-1111-1111-111111111111/e/y.pdf');
  INSERT INTO r(caso, ok, detalhe) VALUES ('11b membro não sobe', false, '');
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r(caso, ok, detalhe) VALUES ('11b membro não sobe', true, ''); END $$;
INSERT INTO r(caso, ok, detalhe) SELECT '11c membro lê', count(*) = 1, '' FROM storage.objects WHERE bucket_id = 'formacoes-materiais';
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000003';
INSERT INTO r(caso, ok, detalhe) SELECT '11d outra paróquia não lê', count(*) = 0, '' FROM storage.objects WHERE bucket_id = 'formacoes-materiais';
DO $$ BEGIN
  INSERT INTO storage.objects (bucket_id, name) VALUES ('formacoes-materiais', '11111111-1111-1111-1111-111111111111/e/z.pdf');
  INSERT INTO r(caso, ok, detalhe) VALUES ('11e outra paróquia não sobe', false, '');
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r(caso, ok, detalhe) VALUES ('11e outra paróquia não sobe', true, ''); END $$;

RESET ROLE;
-- 12. anon sem EXECUTE
INSERT INTO r(caso, ok, detalhe) SELECT '12 anon sem execute', NOT has_function_privilege('anon', 'formacao_confirmar_presenca(uuid)', 'EXECUTE'), '';

SELECT n, caso, CASE WHEN ok THEN 'OK' ELSE 'FALHOU' END AS resultado, detalhe FROM r ORDER BY n;
SELECT count(*) FILTER (WHERE NOT ok) AS falhas, count(*) AS total FROM r;
