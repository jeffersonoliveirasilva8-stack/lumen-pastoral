-- Testes da migration 264 (rodar depois de 259_formacoes_stubs.sql, 264_stubs e a 259/264). Esperado: Param=3 pts, Escalado=0 (já pontua pela escala), 0 após desmarcar.
-- STUB: CREATE TABLE escalas (id uuid PRIMARY KEY, solene bool, tem_bispo bool);
-- STUB: CREATE TABLE escala_membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), escala_id uuid, membro_id uuid, ativo bool);
-- STUB: CREATE TABLE historico_participacoes (anulada bool DEFAULT false, id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, membro_id uuid, escala_id uuid, ministerio_id uuid, tipo_evento text NOT NULL DEFAULT 'escala', origem text, referencia_id uuid, descricao text, presenca text, data date, pontos int);
-- STUB: CREATE UNIQUE INDEX uniq_hist_evento ON historico_participacoes(membro_id, referencia_id) WHERE referencia_id IS NOT NULL AND tipo_evento <> 'escala';
-- STUB: CREATE TABLE escala_convocacoes (escala_id uuid, membro_id uuid, paramentado bool, status text);
-- STUB: CREATE FUNCTION _get_pontos_status(p uuid, s text, so bool, b bool) RETURNS int LANGUAGE sql AS $$ SELECT CASE WHEN b THEN 5 WHEN so THEN 3 ELSE 1 END $$;
\set ON_ERROR_STOP on
INSERT INTO escalas VALUES ('e0000000-0000-0000-0000-000000000001', true, false);
INSERT INTO formacoes_eventos (id,paroquia_id,titulo,data_inicio,escala_id) VALUES ('c0000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Solene', now()-interval '3 day','e0000000-0000-0000-0000-000000000001');
INSERT INTO membros (id,paroquia_id,nome) VALUES ('b0000000-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','Convocado'), ('b0000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Param'),('b0000000-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Escalado');
INSERT INTO escala_membros (escala_id,membro_id,ativo) VALUES ('e0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002',true);
INSERT INTO presencas_eventos (evento_id,membro_id,presente) VALUES ('c0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',null),('c0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002',null);
INSERT INTO historico_participacoes (paroquia_id,membro_id,escala_id,tipo_evento,pontos) VALUES ('11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000003','e0000000-0000-0000-0000-000000000001','convocacao_solene',3);
INSERT INTO presencas_eventos (evento_id,membro_id,presente) VALUES ('c0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000003',null);
INSERT INTO membros (id,paroquia_id,nome) VALUES ('b0000000-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','NoBloco');
INSERT INTO escala_convocacoes VALUES ('e0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000004',true,'presente');
INSERT INTO presencas_eventos (evento_id,membro_id,presente) VALUES ('c0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000004',null);
UPDATE presencas_eventos SET presente=true;
SELECT 'hist (esperado: Param 3 solenidade + Convocado 3 convocacao_solene, sem dobro)', membro_id, tipo_evento, pontos FROM historico_participacoes ORDER BY 2;
SELECT 'pontuacao_recebida', membro_id, pontuacao_recebida FROM presencas_eventos ORDER BY 2;
UPDATE presencas_eventos SET presente=false WHERE membro_id='b0000000-0000-0000-0000-000000000001';
SELECT 'apos desmarcar', count(*) FROM historico_participacoes;
