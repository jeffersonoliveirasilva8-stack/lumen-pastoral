SELECT jsonb_pretty(jsonb_build_object(
 'rpc', (SELECT jsonb_agg(jsonb_build_object('args', pg_get_function_identity_arguments(p.oid), 'md5_normalizado', md5(regexp_replace(replace(p.prosrc, chr(13), ''), '[ \t]+\n', E'\n', 'g')), 'eh_a_254', md5(regexp_replace(replace(p.prosrc, chr(13), ''), '[ \t]+\n', E'\n', 'g'))='eeb9b1901560b1e4d99df393dc86af8d', 'acl', p.proacl::text, 'config', p.proconfig)) FROM pg_proc p WHERE p.proname='coord_enviar_aviso_pastoral'),
 'coluna_remetente_user_id_254', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='comunicacao_pastoral_mensagens' AND column_name='remetente_user_id'),
 'coluna_atuacao_ja_existe', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='comunicacao_pastoral_mensagens' AND column_name='destinatario_atuacao_id'),
 'outras_funcoes_que_citam_rpc', (SELECT jsonb_agg(proname) FROM pg_proc WHERE prosrc ILIKE '%coord_enviar_aviso_pastoral%' AND proname <> 'coord_enviar_aviso_pastoral'),
 'atuacoes', (SELECT jsonb_agg(jsonb_build_object('nome', ap.nome, 'elegiveis', (SELECT count(*) FROM membro_atuacoes ma JOIN membros m ON m.id=ma.membro_id WHERE ma.atuacao_id=ap.id AND m.ativo AND m.conta_ativada AND m.whatsapp_opt_in AND nullif(btrim(m.whatsapp_telefone),'') IS NOT NULL))) FROM atuacoes_pastorais ap WHERE ap.paroquia_id='fd2cb8e4-3c08-48ac-a9a9-f35bf7122c6f' AND ap.ativo)
));
