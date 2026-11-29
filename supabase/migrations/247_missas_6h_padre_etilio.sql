-- Migration 247 — Cadastra a missa das 6h (segunda a sábado, Pe. Etílio)
--
-- Dados da Paróquia Nossa Senhora Mãe da Igreja
--   (fd2cb8e4-3c08-48ac-a9a9-f35bf7122c6f). Depende da 246.
--
-- O que faz, para cada dia de segunda (1) a sábado (6):
--   • Cria a missa padrão "Matriz - <Dia>-feira - 6h" às 06:00, semanal,
--     com exige_disponibilidade = true (só escala quem declarou que pode).
--   • Usa como tipo de missa o tipo cujo nome contém "Etílio" (com ou sem
--     acento). As funções da missa vêm desse tipo (tipo_missa_funcoes), igual
--     às outras missas celebradas por ele.
--   • Se já existe uma missa padrão com o tipo do Pe. Etílio que tenha funções
--     próprias (missa_padrao_funcoes), copia essas funções também, para a
--     missa das 6h ficar idêntica a ela. Local e duração também são copiados
--     dessa missa modelo (padrão: 06:00–07:00, sem local).
--   • Se já existe missa ativa às 06:00 nesse dia, não duplica: apenas marca
--     exige_disponibilidade = true e preenche o tipo se estiver vazio.
--
-- Se nenhum tipo de missa com "Etílio" for encontrado, as missas são criadas
-- sem tipo e a migration avisa (NOTICE). Nesse caso, configure as funções em
-- Configurações › Paróquia › Missas Padrão antes de gerar a escala.
--
-- Idempotente: pode rodar mais de uma vez.

DO $$
DECLARE
  c_paroquia  CONSTANT UUID := 'fd2cb8e4-3c08-48ac-a9a9-f35bf7122c6f';
  v_dias      TEXT[] := ARRAY['Domingo','Segunda-feira','Terça-feira','Quarta-feira',
                              'Quinta-feira','Sexta-feira','Sábado'];
  v_tipo_id   UUID;
  v_modelo    RECORD;
  v_prefixo   TEXT := 'Matriz';
  v_duracao   INTERVAL := INTERVAL '1 hour';
  v_dia       INT;
  v_missa_id  UUID;
  v_tem_atu   BOOLEAN;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM paroquias WHERE id = c_paroquia) THEN
    RAISE NOTICE '247: paróquia % não existe neste banco, nada a fazer.', c_paroquia;
    RETURN;
  END IF;

  -- Tipo de missa do Pe. Etílio
  SELECT id INTO v_tipo_id
  FROM tipos_missa
  WHERE paroquia_id = c_paroquia
    AND ativo = true
    AND translate(lower(nome), 'íìî', 'iii') LIKE '%etilio%'
  ORDER BY ordem
  LIMIT 1;

  IF v_tipo_id IS NULL THEN
    RAISE NOTICE '247: nenhum tipo de missa com "Etílio" no nome. Missas das 6h criadas sem tipo; configure as funções manualmente.';
  END IF;

  -- Missa modelo (já celebrada pelo Pe. Etílio), para copiar local/duração/funções
  SELECT mp.* INTO v_modelo
  FROM missas_padrao mp
  WHERE mp.paroquia_id = c_paroquia
    AND mp.ativo = true
    AND (mp.hora_inicio IS NULL OR mp.hora_inicio <> TIME '06:00')
    AND (
      (v_tipo_id IS NOT NULL AND mp.tipo_missa_id = v_tipo_id)
      OR translate(lower(mp.nome), 'íìî', 'iii') LIKE '%etilio%'
    )
  ORDER BY (SELECT count(*) FROM missa_padrao_funcoes f WHERE f.missa_padrao_id = mp.id) DESC,
           mp.dia_semana, mp.hora_inicio
  LIMIT 1;

  IF v_modelo.id IS NOT NULL THEN
    IF position(' - ' IN v_modelo.nome) > 0 THEN
      v_prefixo := split_part(v_modelo.nome, ' - ', 1);
    END IF;
    IF v_modelo.hora_inicio IS NOT NULL AND v_modelo.hora_fim IS NOT NULL
       AND v_modelo.hora_fim > v_modelo.hora_inicio THEN
      v_duracao := v_modelo.hora_fim - v_modelo.hora_inicio;
    END IF;
    IF v_tipo_id IS NULL THEN
      v_tipo_id := v_modelo.tipo_missa_id;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'missa_padrao_funcoes'
      AND column_name = 'atuacoes_exigidas'
  ) INTO v_tem_atu;

  FOR v_dia IN 1..6 LOOP
    SELECT id INTO v_missa_id
    FROM missas_padrao
    WHERE paroquia_id = c_paroquia
      AND dia_semana = v_dia
      AND hora_inicio = TIME '06:00'
      AND ativo = true
    LIMIT 1;

    IF v_missa_id IS NOT NULL THEN
      UPDATE missas_padrao
         SET exige_disponibilidade = true,
             tipo_missa_id = COALESCE(tipo_missa_id, v_tipo_id)
       WHERE id = v_missa_id;
      RAISE NOTICE '247: % 06:00 já existia (%), marcada como opt-in.', v_dias[v_dia + 1], v_missa_id;
      CONTINUE;
    END IF;

    INSERT INTO missas_padrao (
      paroquia_id, nome, dia_semana, hora_inicio, hora_fim, local, tipo,
      tipo_missa_id, recorrencia, solene, tem_adoracao, tem_bispo, ativo,
      ordem, observacoes, exige_disponibilidade
    ) VALUES (
      c_paroquia,
      v_prefixo || ' - ' || v_dias[v_dia + 1] || ' - 6h',
      v_dia,
      TIME '06:00',
      (TIME '06:00' + v_duracao),
      v_modelo.local,
      COALESCE(v_modelo.tipo, 'missa'),
      v_tipo_id,
      '{"tipo":"semanal"}'::jsonb,
      false, false, false, true,
      0,
      'Celebrante: Pe. Etílio. Escala só com quem declarou disponibilidade no portal.',
      true
    )
    RETURNING id INTO v_missa_id;

    IF v_modelo.id IS NOT NULL THEN
      IF v_tem_atu THEN
        EXECUTE
          'INSERT INTO missa_padrao_funcoes (missa_padrao_id, ministerio_id, quantidade, atuacoes_exigidas)
           SELECT $1, ministerio_id, quantidade, atuacoes_exigidas
           FROM missa_padrao_funcoes WHERE missa_padrao_id = $2
           ON CONFLICT (missa_padrao_id, ministerio_id) DO NOTHING'
        USING v_missa_id, v_modelo.id;
      ELSE
        INSERT INTO missa_padrao_funcoes (missa_padrao_id, ministerio_id, quantidade)
        SELECT v_missa_id, ministerio_id, quantidade
        FROM missa_padrao_funcoes WHERE missa_padrao_id = v_modelo.id
        ON CONFLICT (missa_padrao_id, ministerio_id) DO NOTHING;
      END IF;
    END IF;

    RAISE NOTICE '247: criada % 06:00 (%).', v_dias[v_dia + 1], v_missa_id;
  END LOOP;
END;
$$;
