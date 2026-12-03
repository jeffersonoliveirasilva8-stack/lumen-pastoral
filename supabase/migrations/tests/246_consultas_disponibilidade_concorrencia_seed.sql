-- Seed do teste de concorrência da migration 246 (local, descartável).
INSERT INTO paroquias VALUES ('10000000-0000-0000-0000-000000000001','P1');
INSERT INTO ministerios (id,paroquia_id,nome) VALUES
 ('e0000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Acólito'),
 ('e0000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Cerimoniário');
INSERT INTO membros (id,paroquia_id,nome,auth_user_id) SELECT ('b0000000-0000-0000-0000-00000000000'||g)::uuid,'10000000-0000-0000-0000-000000000001','M'||g,('b0000000-0000-0000-0000-00000000000'||g)::uuid FROM generate_series(1,4) g;
INSERT INTO membro_ministerios (membro_id,ministerio_id) SELECT ('b0000000-0000-0000-0000-00000000000'||g)::uuid,'e0000000-0000-0000-0000-000000000001' FROM generate_series(1,4) g;
INSERT INTO membro_ministerios (membro_id,ministerio_id) VALUES ('b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002');
INSERT INTO user_roles VALUES ('c0000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','admin_paroquial');
-- Responde todas as datas x funções da consulta para o membro logado.
CREATE FUNCTION public.tst_responder(p_consulta uuid) RETURNS void LANGUAGE sql AS $$
  SELECT membro_responder_consulta(p_consulta,
    (SELECT jsonb_agg(jsonb_build_object('data',d.data,'ministerio_id',f.ministerio_id,'disponivel',true))
       FROM consulta_disponibilidade_datas d CROSS JOIN consulta_disponibilidade_funcoes f
      WHERE d.consulta_id=p_consulta AND f.consulta_id=p_consulta
        AND f.ministerio_id IN (SELECT unnest(ministerio_ids) FROM consulta_disponibilidade_destinatarios
                                 WHERE consulta_id=p_consulta AND membro_id=_portal_membro_id())),
    'obs');
$$;
-- Para o estresse (pgbench do PG16 não tem --continue-on-error): captura o erro e registra.
CREATE TABLE public.tst_log (resultado text);
CREATE FUNCTION public.tst_tenta(p_uid text, p_consulta uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('test.uid', p_uid, true);
  PERFORM tst_responder(p_consulta);
  INSERT INTO tst_log VALUES ('aceita');
EXCEPTION WHEN OTHERS THEN
  INSERT INTO tst_log VALUES ('recusada: '||SQLERRM);
END $$;
