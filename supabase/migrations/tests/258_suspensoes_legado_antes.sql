-- Simula dados de produção ANTES da 258: suspensões criadas pela 189 (ativas) + 1 restabelecimento.
DO $$
DECLARE pa uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; ma uuid := gen_random_uuid(); mb uuid := gen_random_uuid(); mr uuid := gen_random_uuid();
BEGIN
  INSERT INTO paroquias VALUES (pa,'P-A');
  INSERT INTO membros(id,paroquia_id,nome) VALUES (ma,pa,'Legado 1'),(mb,pa,'Legado 2'),(mr,pa,'Restabelecido');
  INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,motivo,ativa) VALUES
    (pa,ma,'suspensao','Taxa de ausência: 2/3 convocações na janela de 45 dias',true),
    (pa,mb,'suspensao','Taxa de ausência: 3/4 convocações na janela de 45 dias',true);
  INSERT INTO membro_decisoes_presenca(paroquia_id,membro_id,tipo,motivo,imune_ate,ativa) VALUES
    (pa,mr,'restabelecimento','ok',CURRENT_DATE+20,true);
END $$;
