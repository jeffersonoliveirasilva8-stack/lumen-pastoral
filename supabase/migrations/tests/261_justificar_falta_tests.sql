-- Testes da migration 261 (rodar depois de 259_formacoes_stubs.sql, 259 e 261).
\set ON_ERROR_STOP on
INSERT INTO paroquias VALUES ('11111111-1111-1111-1111-111111111111','P1');
INSERT INTO auth.users VALUES ('aaaaaaaa-0000-0000-0000-000000000001'),('aaaaaaaa-0000-0000-0000-000000000002'),('aaaaaaaa-0000-0000-0000-000000000003');
INSERT INTO profiles VALUES ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Jeff');
INSERT INTO user_roles VALUES ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','coordenador');
INSERT INTO membros (id, paroquia_id, nome, auth_user_id) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Ana','aaaaaaaa-0000-0000-0000-000000000002'),
 ('bbbbbbbb-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Beto','aaaaaaaa-0000-0000-0000-000000000003');
INSERT INTO formacoes_eventos (id, paroquia_id, titulo, tipo, data_inicio) VALUES
 ('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','F','formacao', now()-interval '1 day'),
 ('cccccccc-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Futura','formacao', now()+interval '1 day');
INSERT INTO presencas_eventos (evento_id, membro_id, presente) VALUES
 ('cccccccc-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000001', false),
 ('cccccccc-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002', true),
 ('cccccccc-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000001', false);
CREATE TEMP TABLE r (n serial, caso text, ok bool, detalhe text);
GRANT ALL ON r TO authenticated; GRANT USAGE ON SEQUENCE r_n_seq TO authenticated;
SET ROLE authenticated;
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
SELECT formacao_confirmar_presenca('cccccccc-0000-0000-0000-000000000001');

-- Ana (falta) justifica com lista confirmada
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000002';
INSERT INTO r(caso, ok, detalhe) SELECT '1 justifica falta', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000001', '  Estava doente ')->>'success') = 'true', '';
INSERT INTO r(caso, ok, detalhe) SELECT '2 texto salvo e falta mantida', justificativa = 'Estava doente' AND presente IS FALSE, coalesce(justificativa,'') FROM presencas_eventos WHERE evento_id='cccccccc-0000-0000-0000-000000000001' AND membro_id='bbbbbbbb-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '3 vazia recusada', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000001', ' ')->>'error') = 'justificativa_vazia', '';
INSERT INTO r(caso, ok, detalhe) SELECT '4 longa recusada', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000001', repeat('x',301))->>'error') = 'justificativa_longa', '';
INSERT INTO r(caso, ok, detalhe) SELECT '5 evento futuro', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000002', 'abc')->>'error') = 'evento_futuro', '';
-- Ana ainda não consegue virar presente nem editar direto
DO $$ BEGIN
  UPDATE presencas_eventos SET presente = true WHERE evento_id='cccccccc-0000-0000-0000-000000000001' AND membro_id='bbbbbbbb-0000-0000-0000-000000000001';
  INSERT INTO r(caso, ok, detalhe) VALUES ('6 não vira presente', false, 'passou');
EXCEPTION WHEN raise_exception THEN INSERT INTO r(caso, ok, detalhe) VALUES ('6 não vira presente', true, ''); END $$;
DO $$ BEGIN
  UPDATE presencas_eventos SET justificativa = 'direto' WHERE evento_id='cccccccc-0000-0000-0000-000000000001' AND membro_id='bbbbbbbb-0000-0000-0000-000000000001';
  INSERT INTO r(caso, ok, detalhe) VALUES ('7 update direto bloqueado', false, 'passou');
EXCEPTION WHEN raise_exception THEN INSERT INTO r(caso, ok, detalhe) VALUES ('7 update direto bloqueado', true, ''); END $$;
-- Beto (presente) não tem falta para justificar
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000003';
INSERT INTO r(caso, ok, detalhe) SELECT '8 presente não justifica', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000001', 'abc')->>'error') = 'sem_falta_registrada', '';
-- sem membro
SET test.uid = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO r(caso, ok, detalhe) SELECT '9 coordenador sem cadastro de membro', (portal_justificar_falta_formacao('cccccccc-0000-0000-0000-000000000001', 'abc')->>'error') = 'membro_nao_encontrado', '';
RESET ROLE;
INSERT INTO r(caso, ok, detalhe) SELECT '10 anon sem execute', NOT has_function_privilege('anon', 'portal_justificar_falta_formacao(uuid,text)', 'EXECUTE'), '';
SELECT n, caso, CASE WHEN ok THEN 'OK' ELSE 'FALHOU' END, detalhe FROM r ORDER BY n;
SELECT count(*) FILTER (WHERE NOT ok) AS falhas, count(*) AS total FROM r;
