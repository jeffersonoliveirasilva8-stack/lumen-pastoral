-- Testes da migration 256 (menos de 48h: indicar substituto no lugar da recusa). Ver o cabeçalho
-- de tests/256_indicar_substituto_stubs.sql para montar o banco local descartável.
\set ON_ERROR_STOP on
CREATE SCHEMA tst;
CREATE FUNCTION tst.eq(label text, a anyelement, b anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN IF a IS NOT DISTINCT FROM b THEN RETURN 'ok '||label||' = '||coalesce(a::text,'NULL'); END IF;
  RAISE EXCEPTION 'FALHOU %: obtido % esperado %', label, a, b; END $$;
CREATE FUNCTION tst.como(p_uid uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('test.uid', p_uid::text, false) $$;

-- Dados: paróquia P, função Missal (MIN) e Credência (MIN2).
-- A = solicitante; B = elegível; C = só Credência; D = já escalado na mesma missa (Credência);
-- E = indisponível no dia; F = inativo; K = coordenador.
INSERT INTO paroquias VALUES ('00000000-0000-0000-0000-0000000000a1', 'P');
INSERT INTO paroquia_config_escalas VALUES ('00000000-0000-0000-0000-0000000000a1', 48);
INSERT INTO ministerios (id, paroquia_id, nome, cor) VALUES
  ('00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000000a1', 'Missal', '#111'),
  ('00000000-0000-0000-0000-00000000aa02', '00000000-0000-0000-0000-0000000000a1', 'Credência', '#222');
INSERT INTO membros (id, paroquia_id, nome, auth_user_id, ativo, tipo_acesso) VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'Ana',   '10000000-0000-0000-0000-00000000000a', true, 'membro'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a1', 'Bruno', '10000000-0000-0000-0000-00000000000b', true, 'membro'),
  ('00000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-0000000000a1', 'Caio',  NULL, true, 'membro'),
  ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000a1', 'Davi',  NULL, true, 'membro'),
  ('00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000a1', 'Edu',   NULL, true, 'membro'),
  ('00000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000a1', 'Fábio', NULL, false, 'membro'),
  ('00000000-0000-0000-0000-0000000000cc', '00000000-0000-0000-0000-0000000000a1', 'Coord', '10000000-0000-0000-0000-0000000000cc', true, 'coordenador');
INSERT INTO profiles VALUES ('10000000-0000-0000-0000-0000000000cc', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO membro_ministerios VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000aa01'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000aa01'),
  ('00000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-00000000aa02'),
  ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-00000000aa01'),
  ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-00000000aa02'),
  ('00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-00000000aa01'),
  ('00000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-00000000aa01');
-- Missa amanhã às 20h (dentro das 48h), missa de ontem e missa daqui a 10 dias
INSERT INTO escalas (id, paroquia_id, titulo, data, hora_inicio) VALUES
  ('00000000-0000-0000-0000-0000000e0001', '00000000-0000-0000-0000-0000000000a1', 'Amanhã 20h',
     ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1), '20:00'),
  ('00000000-0000-0000-0000-0000000e0002', '00000000-0000-0000-0000-0000000000a1', 'Ontem 20h',
     ((now() AT TIME ZONE 'America/Sao_Paulo')::date - 1), '20:00'),
  ('00000000-0000-0000-0000-0000000e0003', '00000000-0000-0000-0000-0000000000a1', 'Daqui 10 dias',
     ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 10), '20:00');
INSERT INTO escala_membros (id, escala_id, membro_id, ministerio_id, status) VALUES
  ('00000000-0000-0000-0000-0000000f0001', '00000000-0000-0000-0000-0000000e0001', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000aa01', 'pendente'),
  ('00000000-0000-0000-0000-0000000f0002', '00000000-0000-0000-0000-0000000e0001', '00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-00000000aa02', 'confirmado'),
  ('00000000-0000-0000-0000-0000000f0003', '00000000-0000-0000-0000-0000000e0002', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000aa01', 'pendente'),
  ('00000000-0000-0000-0000-0000000f0004', '00000000-0000-0000-0000-0000000e0003', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000aa01', 'confirmado');
INSERT INTO indisponibilidades (membro_id, data) VALUES
  ('00000000-0000-0000-0000-00000000000e', (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1);
-- indisponibilidade cancelada não bloqueia
INSERT INTO indisponibilidades (membro_id, data, cancelada) VALUES
  ('00000000-0000-0000-0000-00000000000b', (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1, true);

\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set SLOT '''00000000-0000-0000-0000-0000000f0001'''

-- 1. A janela de 48h continua sendo informada ao portal
SELECT tst.como('10000000-0000-0000-0000-00000000000a');
SELECT tst.eq('prazo amanhã expirado',
  (SELECT (em->>'prazo_recusa_expirado')::bool FROM jsonb_array_elements(portal_membro_get_escalas_publicadas()) esc,
     jsonb_array_elements(esc->'escala_membros') em WHERE em->>'id' = '00000000-0000-0000-0000-0000000f0001'), true);
SELECT tst.eq('prazo 10 dias aberto',
  (SELECT (em->>'prazo_recusa_expirado')::bool FROM jsonb_array_elements(portal_membro_get_escalas_publicadas()) esc,
     jsonb_array_elements(esc->'escala_membros') em WHERE em->>'id' = '00000000-0000-0000-0000-0000000f0004'), false);

-- 2. Lista de quem pode ser indicado: só Bruno
SELECT tst.eq('lista elegíveis', (SELECT string_agg(nome, ',' ORDER BY nome) FROM portal_buscar_substitutos_escala(:SLOT)), 'Bruno');
SELECT tst.eq('lista de vaga alheia vazia',
  (SELECT count(*) FROM portal_buscar_substitutos_escala('00000000-0000-0000-0000-0000000f0002')), 0::bigint);

-- 3. Validações
SELECT tst.eq('sem motivo', portal_indicar_substituto(:SLOT, :B, '  ')->>'error', 'motivo_obrigatorio');
SELECT tst.eq('outra função', portal_indicar_substituto(:SLOT, '00000000-0000-0000-0000-00000000000c', 'Viagem a trabalho')->>'error', 'fora_do_ministerio');
SELECT tst.eq('já escalado', portal_indicar_substituto(:SLOT, '00000000-0000-0000-0000-00000000000d', 'Viagem a trabalho')->>'error', 'ja_escalado_nesta_escala');
SELECT tst.eq('indisponível', portal_indicar_substituto(:SLOT, '00000000-0000-0000-0000-00000000000e', 'Viagem a trabalho')->>'error', 'indisponivel_na_data');
SELECT tst.eq('inativo', portal_indicar_substituto(:SLOT, '00000000-0000-0000-0000-00000000000f', 'Viagem a trabalho')->>'error', 'membro_invalido');
SELECT tst.eq('a si mesmo', portal_indicar_substituto(:SLOT, :A, 'Viagem a trabalho')->>'error', 'membro_invalido');
SELECT tst.eq('missa passada', portal_indicar_substituto('00000000-0000-0000-0000-0000000f0003', :B, 'Viagem a trabalho')->>'error', 'escala_passada');
SELECT tst.como('10000000-0000-0000-0000-00000000000b');
SELECT tst.eq('vaga de outro membro', portal_indicar_substituto(:SLOT, :B, 'Viagem a trabalho')->>'error', 'sem_permissao');
SELECT tst.como('10000000-0000-0000-0000-00000000000a');
SELECT tst.eq('nada criado', (SELECT count(*) FROM substituicoes), 0::bigint);

-- 4. Indicação válida: pedido aguardando aprovação, escala ainda sem mudança
SELECT tst.eq('indicar Bruno', (portal_indicar_substituto(:SLOT, :B, 'Viagem a trabalho')->>'success')::bool, true);
SELECT tst.eq('status com_voluntario', (SELECT status FROM substituicoes), 'com_voluntario');
SELECT tst.eq('substituto gravado', (SELECT substituto_id FROM substituicoes), :B::uuid);
SELECT tst.eq('marcado como indicado', (SELECT indicado_pelo_solicitante FROM substituicoes), true);
SELECT tst.eq('não abre para membros', (SELECT aberta_para_membros FROM substituicoes), false);
SELECT tst.eq('Ana segue escalada', (SELECT membro_id FROM escala_membros WHERE id = :SLOT AND ativo), :A::uuid);
SELECT tst.eq('Bruno avisado', (SELECT count(*) FROM notificacoes WHERE destinatario_id = :B AND titulo = 'Você foi indicado como substituto'), 1::bigint);
SELECT tst.eq('histórico', (SELECT acao FROM historico_substituicoes), 'indicado_pelo_membro');
SELECT tst.eq('pedido duplicado', portal_indicar_substituto(:SLOT, :B, 'Viagem a trabalho')->>'error', 'substituicao_ja_ativa');
SELECT tst.eq('portal mostra pendência',
  (SELECT (em->>'substituicao_status') || '/' || (em->>'substituto_indicado_nome') FROM jsonb_array_elements(portal_membro_get_escalas_publicadas()) esc,
     jsonb_array_elements(esc->'escala_membros') em WHERE em->>'id' = '00000000-0000-0000-0000-0000000f0001'), 'com_voluntario/Bruno');

-- 5. Painel da coordenação vê a indicação
SELECT tst.como('10000000-0000-0000-0000-0000000000cc');
SELECT tst.eq('painel: indicado', (SELECT indicado_pelo_solicitante || '/' || substituto_nome FROM coord_get_substituicoes(NULL)), 'true/Bruno');

-- 6. Coordenação rejeita: pedido encerrado, Ana continua escalada, Bruno avisado
SELECT tst.eq('rejeitar', coord_rejeitar_substituicao((SELECT id FROM substituicoes), 'Bruno já serve no sábado')->>'acao', 'rejeitada');
SELECT tst.eq('status rejeitada', (SELECT status FROM substituicoes), 'rejeitada');
SELECT tst.eq('Ana ainda escalada', (SELECT membro_id FROM escala_membros WHERE id = :SLOT AND ativo), :A::uuid);
SELECT tst.eq('Bruno avisado da rejeição', (SELECT count(*) FROM notificacoes WHERE destinatario_id = :B AND titulo = 'Troca não aprovada'), 1::bigint);

-- 7. Ana indica de novo e a coordenação aprova: Bruno entra confirmado, Ana sai
SELECT tst.como('10000000-0000-0000-0000-00000000000a');
SELECT tst.eq('reindicar', (portal_indicar_substituto(:SLOT, :B, 'Viagem a trabalho')->>'success')::bool, true);
SELECT tst.como('10000000-0000-0000-0000-0000000000cc');
SELECT tst.eq('aprovar', (coord_aprovar_substituicao((SELECT id FROM substituicoes WHERE status = 'com_voluntario'))->>'success')::bool, true);
SELECT tst.eq('Ana saiu', (SELECT ativo FROM escala_membros WHERE id = :SLOT), false);
SELECT tst.eq('Bruno confirmado', (SELECT status FROM escala_membros WHERE membro_id = :B AND escala_id = '00000000-0000-0000-0000-0000000e0001' AND ativo), 'confirmado');

-- 8. Voluntário comum (não indicado pelo membro): rejeição continua reabrindo a vaga (comportamento da 141)
INSERT INTO substituicoes (paroquia_id, escala_id, escala_membro_id, solicitante_id, substituto_id, status)
VALUES ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000e0003', '00000000-0000-0000-0000-0000000f0004',
        :A, :B, 'com_voluntario');
SELECT tst.eq('rejeitar voluntário', coord_rejeitar_substituicao(
  (SELECT id FROM substituicoes WHERE escala_membro_id = '00000000-0000-0000-0000-0000000f0004'), 'teste')->>'acao', 'voluntario_rejeitado');
SELECT tst.eq('volta a solicitada', (SELECT status FROM substituicoes WHERE escala_membro_id = '00000000-0000-0000-0000-0000000f0004'), 'solicitada');

SELECT 'TODOS OS TESTES PASSARAM';
