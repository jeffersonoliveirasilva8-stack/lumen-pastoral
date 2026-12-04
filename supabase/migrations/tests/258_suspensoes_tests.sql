-- Testes da migration 258 (fluxo de aprovação de suspensões). Roda no banco local preparado
-- pelos stubs (ver cabeçalho de 258_suspensoes_stubs.sql). Imprime "ok ..." / "FALHOU ...".
CREATE TABLE tres (n serial, nome text, ok bool, det text);
CREATE TABLE ids (k text PRIMARY KEY, id uuid);
CREATE FUNCTION i(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM ids WHERE k = p $$;
CREATE FUNCTION chk(p_nome text, p_ok bool, p_det text DEFAULT NULL) RETURNS void LANGUAGE sql AS
  $$ INSERT INTO tres(nome, ok, det) VALUES (p_nome, coalesce(p_ok,false), p_det) $$;
CREATE FUNCTION as_user(p text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('test.uid', coalesce(i('u_'||p)::text,''), false) $$;
CREATE FUNCTION decidir(p_user text, p_decisao uuid, p_aprovar bool, p_just text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM as_user(p_user); RETURN coord_decidir_suspensao(p_decisao, p_aprovar, p_just); END $$;
CREATE FUNCTION calc(p_user text, p_par uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM as_user(p_user); RETURN coord_calcular_suspensoes_fase6c(p_par); END $$;
CREATE FUNCTION restab(p_user text, p_membro text, p_motivo text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM as_user(p_user); RETURN coord_restabelecer_membro_presenca(i(p_membro), p_motivo); END $$;
CREATE FUNCTION revis(p_user text, p_id uuid, p_just text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM as_user(p_user); RETURN coord_revisar_suspensao(p_id, p_just); END $$;
CREATE FUNCTION pend(p_membro text) RETURNS uuid LANGUAGE sql AS
  $$ SELECT id FROM membro_decisoes_presenca WHERE membro_id = i(p_membro) AND tipo='suspensao' AND status='pendente' $$;
CREATE FUNCTION st(p_membro text) RETURNS text LANGUAGE sql AS
  $$ SELECT string_agg(status || ':' || ativa::text, ',' ORDER BY criado_em) FROM membro_decisoes_presenca WHERE membro_id = i(p_membro) AND tipo='suspensao' $$;
CREATE FUNCTION ef(p_membro text) RETURNS bool LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM coord_get_elegibilidade_presenca('aaaaaaaa-0000-0000-0000-000000000001') e
       WHERE e.membro_id = i(p_membro) AND e.tipo='suspensao') $$;

DO $$
DECLARE
  pa uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  pb uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  m1 uuid := gen_random_uuid(); m2 uuid := gen_random_uuid(); m3 uuid := gen_random_uuid(); mb1 uuid := gen_random_uuid();
  u text; mid uuid;
BEGIN
  INSERT INTO paroquias VALUES (pb,'P-B');
  INSERT INTO ministerios(id,paroquia_id,nome) VALUES (m1,pa,'Missal'),(m2,pa,'Coroinhas'),(m3,pa,'Leitores'),(mb1,pb,'Missal B');
  INSERT INTO ids VALUES ('m1',m1),('m2',m2),('m3',m3),('mb1',mb1);
  -- usuários (uid) e fichas
  FOREACH u IN ARRAY ARRAY['coordMissal','coordLinha','coordSemMin','adminA','lider','comum','adminB','coordB','alvoMissal','alvoCoro','alvoLeit','alvoSelf','alvoB','adminSusp','alvoManual','alvoImune'] LOOP
    INSERT INTO ids VALUES ('u_'||u, gen_random_uuid());
    INSERT INTO auth.users VALUES (i('u_'||u));
    mid := gen_random_uuid();
    INSERT INTO ids VALUES (u, mid);
    INSERT INTO membros(id,paroquia_id,nome,auth_user_id) VALUES (mid, CASE WHEN u IN ('adminB','coordB','alvoB') THEN pb ELSE pa END, u, i('u_'||u));
    INSERT INTO profiles VALUES (i('u_'||u), CASE WHEN u IN ('adminB','coordB','alvoB') THEN pb ELSE pa END, 'Nome '||u);
  END LOOP;
  -- papéis
  INSERT INTO user_roles VALUES (i('u_coordMissal'),pa,'coordenador'),(i('u_adminA'),pa,'admin_paroquial'),(i('u_lider'),pa,'lider'),
    (i('u_adminB'),pb,'admin_paroquial'),(i('u_coordB'),pb,'coordenador'),(i('u_coordSemMin'),pa,'coordenador'),(i('u_adminSusp'),pa,'admin_paroquial');
  INSERT INTO coordenadores(paroquia_id,membro_id,nome,ativo) VALUES (pa,i('coordLinha'),'Linha',true);
  -- ministérios: coordMissal e alvoMissal em Missal; coordLinha (via tabela coordenadores) e alvoCoro em Coroinhas; alvoLeit em Leitores
  INSERT INTO membro_ministerios VALUES (i('coordMissal'),m1),(i('alvoMissal'),m1),(i('coordLinha'),m2),(i('alvoCoro'),m2),
    (i('alvoLeit'),m3),(i('alvoSelf'),m1),(i('adminSusp'),m1),(i('alvoManual'),m1),(i('alvoImune'),m1),(i('coordB'),mb1),(i('alvoB'),mb1);
  -- histórico: 3 convocações, 2 faltas nos últimos dias => atende o critério
  FOREACH u IN ARRAY ARRAY['alvoMissal','alvoCoro','alvoLeit','alvoSelf','adminSusp','alvoImune'] LOOP
    INSERT INTO historico_participacoes(paroquia_id,membro_id,presenca,data) VALUES
      (pa,i(u),'presente',CURRENT_DATE-12),(pa,i(u),'faltou',CURRENT_DATE-8),(pa,i(u),'faltou',CURRENT_DATE-3);
  END LOOP;
  INSERT INTO historico_participacoes(paroquia_id,membro_id,presenca,data) VALUES
    (pb,i('alvoB'),'presente',CURRENT_DATE-12),(pb,i('alvoB'),'faltou',CURRENT_DATE-8),(pb,i('alvoB'),'faltou',CURRENT_DATE-3);
  -- alvoImune: restabelecido há pouco, com imunidade vigente
  INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,motivo,imune_ate,ativa,criado_em) VALUES
    (pa,i('alvoImune'),'restabelecimento','ok',CURRENT_DATE+30,true, now() - interval '30 days');
  -- alvoManual: suspensão por outro motivo (inserida manualmente por quem tem acesso ao banco)
  INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,motivo,ativa,origem,status) VALUES
    (pa,i('alvoManual'),'suspensao','Afastamento pedido pelo pároco',true,'manual','aprovada');
END $$;

-- ═══ Legado preservado (antes de qualquer cálculo) ═══
SELECT chk('legado: 2 suspensões antigas seguem ativas, aprovadas, sem aprovação registrada',
  (SELECT count(*) FROM membro_decisoes_presenca WHERE origem='legado_automatica' AND ativa AND status='aprovada' AND decidido_por IS NULL AND decidido_em IS NULL) = 2);

-- ═══ Cálculo: só cria PEDIDOS ═══
SELECT chk('calc: coordenador cria pedidos (success)', (calc('coordMissal','aaaaaaaa-0000-0000-0000-000000000001')->>'success')::bool);
SELECT chk('7. pendente NÃO suspende: ativa=false e fora da elegibilidade',
  (SELECT NOT ativa FROM membro_decisoes_presenca WHERE id = pend('alvoMissal')) AND NOT ef('alvoMissal'));
SELECT chk('calc: 1 pedido pendente por membro que atinge o critério (4 em P-A: Missal, Coro, Leit, Self, adminSusp = 5)',
  (SELECT count(*) FROM membro_decisoes_presenca WHERE tipo='suspensao' AND status='pendente' AND paroquia_id='aaaaaaaa-0000-0000-0000-000000000001') = 5,
  (SELECT count(*)::text FROM membro_decisoes_presenca WHERE status='pendente'));
SELECT chk('calc: imunidade vigente respeitada (alvoImune sem pedido)', pend('alvoImune') IS NULL);
SELECT chk('calc: pedido guarda critério (convocações/ausências)', (SELECT (criterio->>'convocacoes')::int = 3 AND (criterio->>'ausencias')::int = 2 FROM membro_decisoes_presenca WHERE id = pend('alvoMissal')));
SELECT chk('calc: idempotente (2ª execução não duplica)',
  (calc('adminA','aaaaaaaa-0000-0000-0000-000000000001')->>'novos_pedidos')::int = 0
  AND (SELECT count(*) FROM membro_decisoes_presenca WHERE tipo='suspensao' AND status='pendente' AND paroquia_id='aaaaaaaa-0000-0000-0000-000000000001') = 5);
SELECT chk('calc: gera notificação da coordenação', (SELECT count(*) FROM notificacoes WHERE titulo LIKE 'Pedido de suspensão aguardando%' AND apenas_coordenacao) >= 5);
SELECT chk('calc: usuário comum não executa', calc('comum','aaaaaaaa-0000-0000-0000-000000000001')->>'error' = 'sem_permissao');
SELECT chk('calc: admin de P-B não calcula P-A', calc('adminB','aaaaaaaa-0000-0000-0000-000000000001')->>'error' = 'sem_permissao');
SELECT chk('calc: legado e suspensão manual não viram pedidos', (SELECT count(*) FROM membro_decisoes_presenca WHERE status='pendente' AND membro_id IN (SELECT membro_id FROM membro_decisoes_presenca WHERE origem IN ('legado_automatica','manual') AND tipo='suspensao')) = 0);
SELECT chk('calc P-B (admin B) cria pedido só em P-B', (calc('adminB','bbbbbbbb-0000-0000-0000-000000000002')->>'novos_pedidos')::int = 1 AND pend('alvoB') IS NOT NULL);

-- ═══ Permissões ═══
SELECT chk('1. coordenador aprova membro da própria função (Missal)',
  (decidir('coordMissal', pend('alvoMissal'), true)->>'success')::bool);
SELECT chk('8. aprovação efetiva: ativa, aprovada, quem/quando, motivo e critério preservados, elegibilidade',
  (SELECT ativa AND status='aprovada' AND decidido_por = i('u_coordMissal') AND decidido_em IS NOT NULL
      AND motivo LIKE 'Taxa de ausência%' AND criterio IS NOT NULL FROM membro_decisoes_presenca WHERE membro_id = i('alvoMissal') AND tipo='suspensao')
  AND ef('alvoMissal'));
SELECT chk('2. coordenador NÃO aprova membro de outra função (Coroinhas)',
  decidir('coordMissal', pend('alvoCoro'), true)->>'error' = 'sem_permissao' AND st('alvoCoro') = 'pendente:false');
SELECT chk('2b. coordenador NÃO rejeita membro de outra função', decidir('coordMissal', pend('alvoLeit'), false, 'tentativa indevida')->>'error' = 'sem_permissao');
SELECT chk('2c. coordenador cadastrado só em coordenadores (linha ativa) decide na própria função',
  (decidir('coordLinha', pend('alvoCoro'), true)->>'success')::bool);
SELECT chk('2d. coordenador sem ministério vinculado é negado', decidir('coordSemMin', pend('alvoLeit'), true)->>'error' = 'sem_permissao');
SELECT chk('3. admin paroquial aprova qualquer membro da própria paróquia (Leitores)', (decidir('adminA', pend('alvoLeit'), true)->>'success')::bool);
SELECT chk('4. admin de P-A NÃO decide membro de P-B', decidir('adminA', pend('alvoB'), true)->>'error' = 'sem_permissao' AND st('alvoB') = 'pendente:false');
SELECT chk('4b. admin de P-B decide só em P-B', (decidir('adminB', pend('alvoB'), false, 'Justificado pelo coordenador')->>'success')::bool);
SELECT chk('4c. coordenador de P-B NÃO decide em P-A', decidir('coordB', pend('adminSusp'), true)->>'error' = 'sem_permissao');
SELECT chk('5. membro comum não aprova nem rejeita',
  decidir('comum', pend('alvoSelf'), true)->>'error' = 'sem_permissao' AND decidir('comum', pend('alvoSelf'), false, 'quero rejeitar')->>'error' = 'sem_permissao');
SELECT chk('5b. "lider" (auxiliar) não decide', decidir('lider', pend('alvoSelf'), true)->>'error' = 'sem_permissao');
SELECT chk('5c. sem login não decide', decidir('nenhum', pend('alvoSelf'), true, null)->>'error' = 'not_authenticated');
SELECT chk('6. membro não aprova/rejeita a própria suspensão (nem sendo admin)',
  decidir('alvoSelf', pend('alvoSelf'), true)->>'error' = 'sem_permissao'
  AND decidir('adminSusp', pend('adminSusp'), true)->>'error' = 'sem_permissao'
  AND decidir('adminSusp', pend('adminSusp'), false, 'justificativa de teste')->>'error' = 'sem_permissao'
  AND st('alvoSelf') = 'pendente:false' AND st('adminSusp') = 'pendente:false');

-- ═══ Rejeição ═══
SELECT chk('9. rejeição exige justificativa', decidir('adminA', pend('alvoSelf'), false, '  ')->>'error' = 'justificativa_obrigatoria' AND st('alvoSelf') = 'pendente:false');
SELECT chk('9b. rejeição aceita com justificativa', (decidir('adminA', pend('alvoSelf'), false, 'Faltas justificadas ao coordenador')->>'success')::bool);
SELECT chk('9b2. rejeição NÃO suspende e registra quem/quando/justificativa',
  (SELECT status='rejeitada' AND NOT ativa AND decidido_por=i('u_adminA') AND decidido_em IS NOT NULL AND decisao_justificativa LIKE 'Faltas%' FROM membro_decisoes_presenca WHERE membro_id=i('alvoSelf') AND tipo='suspensao')
  AND NOT ef('alvoSelf'));
SELECT chk('9c. recálculo não recria pedido por faltas já avaliadas', (calc('adminA','aaaaaaaa-0000-0000-0000-000000000001')->>'success')::bool AND pend('alvoSelf') IS NULL AND st('alvoSelf')='rejeitada:false');

-- ═══ Decisão duplicada / alteração de decididos ═══
SELECT chk('10. aprovar duas vezes é bloqueado', decidir('adminA', (SELECT id FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='suspensao'), true)->>'error' = 'pedido_ja_decidido');
SELECT chk('10b. rejeitar depois de aprovada é bloqueado', decidir('adminA', (SELECT id FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='suspensao'), false, 'mudei de ideia')->>'error' = 'pedido_ja_decidido');
SELECT chk('10c. aprovar depois de rejeitada é bloqueado', decidir('adminA', (SELECT id FROM membro_decisoes_presenca WHERE membro_id=i('alvoSelf') AND tipo='suspensao'), true)->>'error' = 'pedido_ja_decidido');
DO $$
DECLARE ok bool;
BEGIN
  BEGIN UPDATE membro_decisoes_presenca SET decisao_justificativa='adulterado' WHERE membro_id=i('alvoSelf') AND tipo='suspensao'; ok:=false;
  EXCEPTION WHEN OTHERS THEN ok := SQLERRM = 'pedido_ja_decidido'; END;
  PERFORM chk('10d. trigger bloqueia edição direta de pedido rejeitado', ok);
  BEGIN UPDATE membro_decisoes_presenca SET status='rejeitada', ativa=false WHERE membro_id=i('alvoLeit') AND tipo='suspensao'; ok:=false;
  EXCEPTION WHEN OTHERS THEN ok := SQLERRM = 'pedido_ja_decidido'; END;
  PERFORM chk('10e. trigger bloqueia mudar status de suspensão aprovada', ok);
  BEGIN UPDATE membro_decisoes_presenca SET ativa=true WHERE membro_id=i('alvoB') AND tipo='suspensao'; ok:=false;
  EXCEPTION WHEN OTHERS THEN ok := true; END;
  PERFORM chk('10f. rejeitada de P-B também imutável', ok);
END $$;

-- ═══ Suspensões manuais/outro motivo e legado preservados; reavaliação não remove ═══
SELECT chk('11. calc preserva suspensão manual/outro motivo (continua ativa, motivo intacto)',
  (SELECT ativa AND motivo='Afastamento pedido pelo pároco' AND origem='manual' FROM membro_decisoes_presenca WHERE membro_id=i('alvoManual') AND tipo='suspensao'));
-- anula as faltas de alvoMissal (aprovado) e dos legados não têm histórico => critério deixa de ser atendido
UPDATE historico_participacoes SET anulada = true WHERE membro_id = i('alvoMissal');
SELECT chk('12. reavaliação: calc roda', (calc('adminA','aaaaaaaa-0000-0000-0000-000000000001')->>'success')::bool);
SELECT chk('12b. suspensão aprovada que não atende mais continua ATIVA (não é removida) e fica sinalizada',
  (SELECT ativa AND status='aprovada' AND criterio_atendido = false AND reavaliado_em IS NOT NULL FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='suspensao')
  AND ef('alvoMissal'));
SELECT chk('12c. reavaliação gera aviso à coordenação', EXISTS (SELECT 1 FROM notificacoes WHERE titulo = 'Suspensão precisa de reavaliação' AND mensagem LIKE 'alvoMissal%'));
SELECT chk('12d. suspensões legadas continuam ativas após reavaliação, sinalizadas (critério não atendido)',
  (SELECT count(*) FROM membro_decisoes_presenca WHERE origem='legado_automatica' AND ativa AND status='aprovada' AND criterio_atendido = false AND decidido_por IS NULL) = 2);
SELECT chk('12e. suspensão manual não é sinalizada nem alterada pelo cálculo', (SELECT criterio_atendido IS NULL AND reavaliado_em IS NULL AND ativa FROM membro_decisoes_presenca WHERE membro_id=i('alvoManual') AND tipo='suspensao') AND NOT EXISTS (SELECT 1 FROM notificacoes WHERE mensagem LIKE 'alvoManual%'));

-- ═══ Retirada (restabelecimento) ═══
SELECT chk('13. coordenador de outra função não retira suspensão', restab('coordLinha','alvoMissal','tentando retirar sem escopo')->>'error' = 'sem_permissao');
SELECT chk('13b. retirada exige justificativa', restab('coordMissal','alvoMissal',' ')->>'error' = 'justificativa_obrigatoria');
SELECT chk('13c. própria suspensão não pode ser retirada pelo próprio membro', restab('alvoMissal','alvoMissal','me liberando sozinho')->>'error' = 'sem_permissao');
SELECT chk('13d. coordenador da função retira a suspensão', (restab('coordMissal','alvoMissal','Faltas anuladas após revisão')->>'success')::bool);
SELECT chk('13d2. retirada: histórico preservado + 45 dias de imunidade registrados',
  (SELECT NOT ativa AND status='aprovada' AND encerrada_por=i('u_coordMissal') AND encerrada_em IS NOT NULL AND encerrada_motivo LIKE 'Faltas%' AND decidido_por=i('u_coordMissal') FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='suspensao')
  AND (SELECT imune_ate = CURRENT_DATE + 45 AND ativa AND suspensao_id IS NOT NULL FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='restabelecimento')
  AND NOT ef('alvoMissal')
  AND EXISTS (SELECT 1 FROM coord_get_elegibilidade_presenca('aaaaaaaa-0000-0000-0000-000000000001') e WHERE e.membro_id=i('alvoMissal') AND e.tipo='restabelecimento'));
UPDATE historico_participacoes SET anulada = false WHERE membro_id = i('alvoMissal');
SELECT chk('13e. imunidade/janela respeitadas: calc não cria novo pedido após a retirada', (calc('adminA','aaaaaaaa-0000-0000-0000-000000000001')->>'success')::bool AND pend('alvoMissal') IS NULL);
SELECT chk('13f. retirar quem não está suspenso falha', restab('adminA','alvoMissal','segunda retirada')->>'error' = 'membro_nao_suspenso');
SELECT chk('13g. retirada preserva a linha da suspensão (histórico)', (SELECT count(*) FROM membro_decisoes_presenca WHERE membro_id=i('alvoMissal') AND tipo='suspensao') = 1);

-- ═══ Revisão de legado ═══
SELECT chk('14. revisão aceita', (revis('adminA',(SELECT id FROM membro_decisoes_presenca WHERE origem='legado_automatica' ORDER BY criado_em LIMIT 1),'Revisado: manter até o fim do mês')->>'success')::bool);
SELECT chk('14a. revisão registra quem/quando e mantém a suspensão ativa',
  (SELECT count(*) FROM membro_decisoes_presenca WHERE origem='legado_automatica' AND ativa AND status='aprovada' AND revisada_por = i('u_adminA') AND revisada_em IS NOT NULL) = 1
  AND (SELECT count(*) FROM membro_decisoes_presenca WHERE origem='legado_automatica' AND ativa) = 2);
SELECT chk('14b. revisão sem permissão é negada', revis('comum',(SELECT id FROM membro_decisoes_presenca WHERE origem='legado_automatica' LIMIT 1),'não deveria')->>'error' = 'sem_permissao');

-- ═══ Listagem com escopo ═══
SELECT as_user('adminA');
SELECT chk('15. listagem: admin A vê P-A (não vê P-B)', (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001')) >= 7
  AND (SELECT count(*) FROM coord_listar_suspensoes('bbbbbbbb-0000-0000-0000-000000000002')) = 0);
SELECT as_user('coordMissal');
SELECT chk('15b. listagem: coordenador vê só a própria função',
  (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001') l WHERE l.membro_nome IN ('alvoCoro','alvoLeit')) = 0
  AND (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001') l WHERE l.membro_nome = 'alvoMissal') >= 1);
SELECT as_user('comum');
SELECT chk('15c. listagem: membro comum não vê nada', (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001')) = 0);
SELECT as_user('lider');
SELECT chk('15c2. listagem: lider não vê nada', (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001')) = 0);
SELECT as_user('adminSusp');
SELECT chk('15d. listagem: decisor não vê a própria suspensão', (SELECT count(*) FROM coord_listar_suspensoes('aaaaaaaa-0000-0000-0000-000000000001') l WHERE l.membro_nome='adminSusp') = 0);
SELECT chk('20. helpers internos não são executáveis por authenticated',
  NOT has_function_privilege('authenticated','public._pode_decidir_suspensao(uuid)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public._suspensao_avaliar_criterio(uuid,uuid)','EXECUTE')
  AND NOT has_function_privilege('anon','public._pode_decidir_suspensao(uuid)','EXECUTE'));

-- ═══ RLS / auditoria / helper ═══
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;
GRANT SELECT ON auth.users TO authenticated;
DO $$
DECLARE n int; ok bool;
BEGIN
  PERFORM as_user('adminA');
  SET LOCAL ROLE authenticated;
  -- admin_paroquial não é lido por _portal_is_admin (só 'lider' etc.); usa lider da P-A para testar RLS de leitura
  PERFORM as_user('lider');
  SELECT count(*) INTO n FROM membro_decisoes_presenca WHERE status <> 'aprovada';
  RESET ROLE;
  PERFORM chk('16. RLS: leitura direta não expõe pedidos pendentes/rejeitados', n = 0, n::text);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE membro_decisoes_presenca SET ativa = true WHERE status='pendente';
    GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN n := 0; END;
  RESET ROLE;
  PERFORM chk('16b. RLS: UPDATE direto por usuário não altera nada', n = 0, n::text);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,ativa,status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', (SELECT id FROM ids WHERE k='alvoLeit'), 'suspensao', true, 'aprovada');
    ok := false;
  EXCEPTION WHEN OTHERS THEN ok := true; END;
  RESET ROLE;
  PERFORM chk('16c. RLS: INSERT direto de suspensão bloqueado', ok);
END $$;
SELECT chk('18. auditoria: criação, decisão e retirada registradas em audit_logs',
  (SELECT count(*) FROM audit_logs WHERE entidade='membro_decisoes_presenca' AND acao='INSERT') >= 6
  AND (SELECT count(*) FROM audit_logs WHERE entidade='membro_decisoes_presenca' AND acao='UPDATE' AND dados_novos ? 'decidido_por') >= 3
  AND EXISTS (SELECT 1 FROM audit_logs WHERE entidade='membro_decisoes_presenca' AND acao='UPDATE' AND dados_novos ? 'encerrada_por'));
SELECT chk('19. _portal_is_admin não foi alterado (ainda inclui lider)',
  pg_get_functiondef('public._portal_is_admin(uuid)'::regprocedure) LIKE '%''super_admin'', ''admin_paroquial'', ''lider''%');

-- ═══ Histórico imutável (membro_suspensao_eventos) ═══
SELECT chk('H1. histórico registra criação, aprovação, rejeição, reavaliação, manutenção e retirada',
  (SELECT array_agg(DISTINCT evento ORDER BY evento) FROM membro_suspensao_eventos) = ARRAY['aprovada','criada','mantida','reavaliada','rejeitada','retirada'],
  (SELECT string_agg(DISTINCT evento, ',') FROM membro_suspensao_eventos));
SELECT chk('H2. cada evento guarda ator, papel, data e justificativa',
  (SELECT bool_and(criado_em IS NOT NULL AND ator_papel IS NOT NULL) FROM membro_suspensao_eventos)
  AND EXISTS (SELECT 1 FROM membro_suspensao_eventos WHERE evento='rejeitada' AND ator_user_id=i('u_adminA') AND ator_papel='admin_paroquial' AND justificativa LIKE 'Faltas%')
  AND EXISTS (SELECT 1 FROM membro_suspensao_eventos WHERE evento='aprovada' AND ator_user_id=i('u_coordMissal') AND ator_papel='coordenador')
  AND EXISTS (SELECT 1 FROM membro_suspensao_eventos WHERE evento='retirada' AND justificativa LIKE 'Faltas anuladas%' AND detalhes ? 'imune_ate'));
SELECT chk('H3. linha de base: suspensões legadas ganharam evento "criada" sem aprovação registrada',
  (SELECT count(*) FROM membro_suspensao_eventos WHERE evento='criada' AND (detalhes->>'sem_aprovacao_registrada')::bool) = 2);
SELECT chk('H4. cada decisão/retirada tem exatamente um evento correspondente',
  (SELECT count(*) FROM membro_suspensao_eventos WHERE evento IN ('aprovada','rejeitada')) = (SELECT count(*) FROM membro_decisoes_presenca WHERE tipo='suspensao' AND decidido_em IS NOT NULL AND origem='automatica' AND status IN ('aprovada','rejeitada')));
DO $$
DECLARE ok bool; antes int; dec uuid; r jsonb; sp int;
BEGIN
  -- UPDATE/DELETE/TRUNCATE barrados mesmo para o dono do banco (trigger)
  BEGIN UPDATE membro_suspensao_eventos SET justificativa='x'; ok:=false; EXCEPTION WHEN OTHERS THEN ok := SQLERRM='historico_suspensao_imutavel'; END;
  PERFORM chk('H5. UPDATE do histórico bloqueado por trigger', ok);
  BEGIN DELETE FROM membro_suspensao_eventos; ok:=false; EXCEPTION WHEN OTHERS THEN ok := SQLERRM='historico_suspensao_imutavel'; END;
  PERFORM chk('H5b. DELETE do histórico bloqueado por trigger', ok);
  BEGIN TRUNCATE membro_suspensao_eventos; ok:=false; EXCEPTION WHEN OTHERS THEN ok := SQLERRM='historico_suspensao_imutavel'; END;
  PERFORM chk('H5c. TRUNCATE do histórico bloqueado por trigger', ok);
  -- Usuário autenticado: sem privilégio nenhum (resultados coletados e gravados após RESET ROLE)
  DECLARE o1 bool; o2 bool; o3 bool; o4 bool;
  BEGIN
    SET LOCAL ROLE authenticated;
    BEGIN UPDATE membro_suspensao_eventos SET justificativa='x'; o1:=false; EXCEPTION WHEN insufficient_privilege THEN o1:=true; WHEN OTHERS THEN o1:=false; END;
    BEGIN DELETE FROM membro_suspensao_eventos; o2:=false; EXCEPTION WHEN insufficient_privilege THEN o2:=true; WHEN OTHERS THEN o2:=false; END;
    BEGIN INSERT INTO membro_suspensao_eventos(paroquia_id,membro_id,decisao_id,evento,ator_papel) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'criada','x'); o3:=false; EXCEPTION WHEN OTHERS THEN o3:=true; END;
    DECLARE n int; BEGIN SELECT count(*) INTO n FROM membro_suspensao_eventos; o4 := (n = 0); EXCEPTION WHEN insufficient_privilege THEN o4:=true; WHEN OTHERS THEN o4:=false; END;
    RESET ROLE;
    PERFORM chk('H6. usuário autenticado não faz UPDATE no histórico', o1);
    PERFORM chk('H6b. usuário autenticado não faz DELETE no histórico', o2);
    PERFORM chk('H6c. usuário autenticado não faz INSERT direto (nem forja histórico)', o3);
    PERFORM chk('H6d. usuário autenticado não lê a tabela diretamente (só pela RPC com escopo)', o4);
  END;
END $$;
-- Falha no histórico desfaz a decisão (mesma transação)
INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,motivo,ativa,status,origem)
  SELECT 'aaaaaaaa-0000-0000-0000-000000000001', i('adminSusp'), 'suspensao', 'teste atomicidade', false, 'pendente', 'automatica'
  WHERE NOT EXISTS (SELECT 1 FROM membro_decisoes_presenca WHERE membro_id=i('adminSusp') AND status='pendente');
CREATE FUNCTION _falha_hist() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha_simulada_historico'; END $$;
CREATE TRIGGER trg_falha_hist BEFORE INSERT ON membro_suspensao_eventos FOR EACH ROW EXECUTE FUNCTION _falha_hist();
DO $$
DECLARE ok bool; r jsonb;
BEGIN
  PERFORM as_user('adminA');
  BEGIN
    r := coord_decidir_suspensao(pend('adminSusp'), true, 'tentando aprovar');
    ok := false;
  EXCEPTION WHEN OTHERS THEN ok := SQLERRM = 'falha_simulada_historico'; END;
  PERFORM chk('H7. se o histórico falhar, a decisão (aprovação) também falha', ok
    AND (SELECT status='pendente' AND NOT ativa FROM membro_decisoes_presenca WHERE id = pend('adminSusp')));
  BEGIN
    r := coord_decidir_suspensao(pend('adminSusp'), false, 'tentando rejeitar');
    ok := false;
  EXCEPTION WHEN OTHERS THEN ok := SQLERRM = 'falha_simulada_historico'; END;
  PERFORM chk('H7b. se o histórico falhar, a rejeição também falha', ok AND pend('adminSusp') IS NOT NULL);
END $$;
DROP TRIGGER trg_falha_hist ON membro_suspensao_eventos;
SELECT chk('H8. sem a falha simulada, a mesma decisão passa', (decidir('adminA', pend('adminSusp'), true, 'agora vai')->>'success')::bool);
SELECT chk('H8b. e registra o evento de aprovação',
  EXISTS (SELECT 1 FROM membro_suspensao_eventos WHERE decisao_id = (SELECT id FROM membro_decisoes_presenca WHERE membro_id=i('adminSusp') AND tipo='suspensao' AND status='aprovada') AND evento='aprovada'));

-- Leitura da linha do tempo: respeita escopo e paróquia
SELECT as_user('adminA');
SELECT chk('H9. admin A lê a linha do tempo de membro de P-A e não de P-B',
  (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoMissal'))) >= 3
  AND (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoB'))) = 0);
SELECT as_user('coordMissal');
SELECT chk('H9b. coordenador lê só a própria função (Missal sim, Coroinhas não)',
  (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoMissal'))) >= 3
  AND (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoCoro'))) = 0);
SELECT as_user('comum');
SELECT chk('H9c. membro comum não lê histórico', (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoMissal'))) = 0);
SELECT as_user('alvoMissal');
SELECT chk('H9d. membro não lê o próprio histórico de suspensão', (SELECT count(*) FROM coord_listar_eventos_suspensao(i('alvoMissal'))) = 0);
SELECT chk('H10. audit_logs continua registrando a tabela de decisões', (SELECT count(*) FROM audit_logs WHERE entidade='membro_decisoes_presenca') > 0);

-- ═══ Compatibilidade: quem consegue ler decisões vigentes pela RPC de elegibilidade (RLS real) ═══
DO $$
DECLARE r record; n int; esperado int; u text;
BEGIN
  SELECT count(*) INTO esperado FROM membro_decisoes_presenca WHERE paroquia_id='aaaaaaaa-0000-0000-0000-000000000001' AND ativa AND status='aprovada';
  PERFORM chk('C0. há decisões vigentes para comparar (>0)', esperado > 0, esperado::text);
  FOREACH u IN ARRAY ARRAY['adminA','lider','coordLinha','coordMissal','comum','adminB'] LOOP
    PERFORM as_user(u);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO n FROM coord_get_elegibilidade_presenca('aaaaaaaa-0000-0000-0000-000000000001');
    RESET ROLE;
    PERFORM chk('C1. elegibilidade via RLS — ' || u || ' vê ' || CASE WHEN u IN ('adminA','lider','coordLinha','coordMissal') THEN 'todas as vigentes' ELSE 'nenhuma' END,
      CASE WHEN u IN ('adminA','lider','coordLinha','coordMissal') THEN n = esperado ELSE n = 0 END, n::text || '/' || esperado::text);
  END LOOP;
  -- pendentes/rejeitadas/encerradas nunca aparecem para o motor
  PERFORM as_user('adminA');
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM coord_get_elegibilidade_presenca('aaaaaaaa-0000-0000-0000-000000000001') e
   WHERE e.tipo='suspensao' AND e.membro_id IN (SELECT membro_id FROM membro_decisoes_presenca WHERE status <> 'aprovada' OR NOT ativa);
  RESET ROLE;
  PERFORM chk('C2. motor nunca vê suspensão pendente/rejeitada/encerrada como vigente', n = 0, n::text);
END $$;

SELECT chk('S1. service_role não insere/altera/apaga direto no histórico',
  NOT has_table_privilege('service_role','public.membro_suspensao_eventos','INSERT')
  AND NOT has_table_privilege('service_role','public.membro_suspensao_eventos','UPDATE')
  AND NOT has_table_privilege('service_role','public.membro_suspensao_eventos','DELETE')
  AND NOT has_table_privilege('service_role','public.membro_suspensao_eventos','TRUNCATE'));
SELECT CASE WHEN ok THEN 'ok   ' ELSE 'FALHOU ' END || nome || coalesce(' [' || det || ']','') FROM tres ORDER BY n;
SELECT CASE WHEN count(*) FILTER (WHERE NOT ok) = 0 THEN 'TODOS OS ' || count(*) || ' TESTES PASSARAM' ELSE count(*) FILTER (WHERE NOT ok) || ' FALHAS de ' || count(*) END FROM tres;
