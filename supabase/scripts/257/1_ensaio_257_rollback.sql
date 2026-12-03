DO $do$
DECLARE
  v_md5 text;
  v_args text;

  v_new_oid oid;
  v_old_exists boolean;
  v_constraint text;

BEGIN
  SET LOCAL statement_timeout = '60s';
  -- Trava: só aplica se a RPC atual for a versão da migration 254 (ignorando CRLF e espaços no fim das linhas).
  SELECT string_agg(md5(regexp_replace(replace(prosrc, chr(13), ''), '[ \t]+\n', E'\n', 'g')), ','), string_agg(pg_get_function_identity_arguments(oid), ' | ')
    INTO v_md5, v_args
  FROM pg_proc WHERE proname = 'coord_enviar_aviso_pastoral' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM 'eeb9b1901560b1e4d99df393dc86af8d' THEN
    RAISE EXCEPTION 'ABORTADO_SEM_ALTERAR: RPC em produção não é a da 254 (md5=%, args=%)', v_md5, v_args;
  END IF;
  EXECUTE $mig$-- Migration 257 — Comunicados: filtro por Atuação + reforços de envio
--
-- Parte da versão da migration 254 de coord_enviar_aviso_pastoral (acesso de
-- responsável via user_roles, remetente_user_id/remetente_nome, sem mm.ativo) e
-- acrescenta, sem afrouxar nada:
--   * 6º parâmetro p_destinatario_atuacao_id (membro_atuacoes / atuacoes_pastorais);
--   * membro, função, escala (publicada) e atuação validados contra a paróquia do aviso;
--   * apenas um segmento por envio;
--   * mensagem vazia ou com mais de 1000 caracteres devolve erro amigável;
--   * telefone em branco não conta como elegível (mesma regra de _pode_enviar_whatsapp);
--   * zero elegíveis devolve erro e não consome o limite por hora;
--   * pg_advisory_xact_lock por remetente: o limite de 3/hora vale mesmo com cliques
--     simultâneos (antes, dois envios ao mesmo tempo passavam do limite);
--   * reenvio idêntico (mesmo remetente, texto e segmento) em 10 minutos é bloqueado;
--   * EXECUTE só para authenticated (antes PUBLIC/anon também tinham).
-- Substitui a migration 243/245 do PR #18, que partia da 176 e desfaria a 254.
-- Idempotente.

ALTER TABLE public.comunicacao_pastoral_mensagens
  ADD COLUMN IF NOT EXISTS destinatario_atuacao_id uuid REFERENCES public.atuacoes_pastorais(id) ON DELETE SET NULL;

ALTER TABLE public.comunicacao_pastoral_mensagens DROP CONSTRAINT IF EXISTS chk_apenas_um_segmento;
ALTER TABLE public.comunicacao_pastoral_mensagens
  ADD CONSTRAINT chk_apenas_um_segmento CHECK (
    ((destinatario_membro_id IS NOT NULL)::int +
     (destinatario_ministerio_id IS NOT NULL)::int +
     (destinatario_escala_id IS NOT NULL)::int +
     (destinatario_atuacao_id IS NOT NULL)::int) <= 1
  );

-- Com o 6º argumento DEFAULT NULL, manter a assinatura de 5 argumentos deixaria
-- chamadas com argumentos nomeados ambíguas. O frontend usa argumentos nomeados,
-- então a versão antiga dele continua funcionando com a nova assinatura.
DROP FUNCTION IF EXISTS public.coord_enviar_aviso_pastoral(uuid, text, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.coord_enviar_aviso_pastoral(
  p_paroquia_id                uuid,
  p_mensagem                   text,
  p_destinatario_membro_id     uuid DEFAULT NULL,
  p_destinatario_ministerio_id uuid DEFAULT NULL,
  p_destinatario_escala_id     uuid DEFAULT NULL,
  p_destinatario_atuacao_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_remetente_id   uuid;
  v_remetente_user uuid;
  v_remetente_nome text;
  v_paroquia_nome  text;
  v_mensagem_id    uuid;
  v_wa_secret      text;
  v_url            text;
  v_membro         record;
  v_payload        jsonb;
  v_total          int := 0;
  v_disparos_hora  int;
  c_max_dest       constant int := 200;
  c_max_hora       constant int := 3;
BEGIN
  -- 1) Ficha de membro com acesso de coordenação.
  SELECT m.id, m.nome INTO v_remetente_id, v_remetente_nome
  FROM   membros m
  WHERE  m.auth_user_id = auth.uid()
    AND  m.paroquia_id  = p_paroquia_id
    AND  m.tipo_acesso  IN ('auxiliar','vice','coordenador','administrador')
    AND  m.ativo        = true
  LIMIT 1;

  -- 2) Responsável sem ficha de membro: user_roles na paróquia do aviso (migration 254).
  IF v_remetente_id IS NULL THEN
    IF auth.uid() IS NOT NULL AND EXISTS (
         SELECT 1 FROM user_roles ur
         WHERE ur.user_id     = auth.uid()
           AND ur.paroquia_id = p_paroquia_id
           AND ur.role IN ('super_admin','admin_paroquial','coordenador')
       ) THEN
      v_remetente_user := auth.uid();
      SELECT COALESCE(NULLIF(btrim(pr.nome_completo), ''), 'Coordenação')
        INTO v_remetente_nome
        FROM profiles pr WHERE pr.id = auth.uid();
      v_remetente_nome := COALESCE(v_remetente_nome, 'Coordenação');
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'Sem permissão para enviar avisos pastorais');
    END IF;
  END IF;

  IF p_mensagem IS NULL OR char_length(btrim(p_mensagem)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Escreva a mensagem antes de enviar.');
  END IF;

  IF char_length(p_mensagem) > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A mensagem passa de 1000 caracteres.');
  END IF;

  IF (
    (p_destinatario_membro_id IS NOT NULL)::int +
    (p_destinatario_ministerio_id IS NOT NULL)::int +
    (p_destinatario_escala_id IS NOT NULL)::int +
    (p_destinatario_atuacao_id IS NOT NULL)::int
  ) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Selecione apenas um tipo de destinatário por envio.');
  END IF;

  IF p_destinatario_membro_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM membros
    WHERE id = p_destinatario_membro_id AND paroquia_id = p_paroquia_id
      AND ativo = true AND conta_ativada = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Membro inválido ou não elegível nesta paróquia.');
  END IF;

  IF p_destinatario_ministerio_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ministerios
    WHERE id = p_destinatario_ministerio_id AND paroquia_id = p_paroquia_id AND ativo = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Função inválida ou pertencente a outra paróquia.');
  END IF;

  IF p_destinatario_escala_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM escalas
    WHERE id = p_destinatario_escala_id AND paroquia_id = p_paroquia_id AND status = 'publicada'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Escala inválida, não publicada ou pertencente a outra paróquia.');
  END IF;

  IF p_destinatario_atuacao_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM atuacoes_pastorais
    WHERE id = p_destinatario_atuacao_id AND paroquia_id = p_paroquia_id AND ativo = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Atuação inválida ou pertencente a outra paróquia.');
  END IF;

  -- Serializa disparos do mesmo remetente (ficha ou login) até o fim da transação.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'coord_enviar_aviso_pastoral:' || COALESCE(v_remetente_id, v_remetente_user)::text, 0));

  -- Reenvio idêntico em menos de 10 minutos = duplicidade (cada disparo gera um
  -- evento_ref_id novo, então a deduplicação de whatsapp_sends não pegaria).
  IF EXISTS (
    SELECT 1 FROM comunicacao_pastoral_mensagens cm
    WHERE cm.remetente_id      IS NOT DISTINCT FROM v_remetente_id
      AND cm.remetente_user_id IS NOT DISTINCT FROM v_remetente_user
      AND cm.paroquia_id  = p_paroquia_id
      AND cm.criado_em    > now() - interval '10 minutes'
      AND cm.mensagem     = p_mensagem
      AND cm.destinatario_membro_id     IS NOT DISTINCT FROM p_destinatario_membro_id
      AND cm.destinatario_ministerio_id IS NOT DISTINCT FROM p_destinatario_ministerio_id
      AND cm.destinatario_escala_id     IS NOT DISTINCT FROM p_destinatario_escala_id
      AND cm.destinatario_atuacao_id    IS NOT DISTINCT FROM p_destinatario_atuacao_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Este mesmo aviso já foi enviado para estes destinatários há menos de 10 minutos.');
  END IF;

  DELETE FROM comunicacao_pastoral_rate_limit
  WHERE  remetente_id IS NOT DISTINCT FROM v_remetente_id
    AND  remetente_user_id IS NOT DISTINCT FROM v_remetente_user
    AND  paroquia_id  = p_paroquia_id
    AND  criado_em    < now() - interval '1 hour';

  SELECT COUNT(*) INTO v_disparos_hora
  FROM   comunicacao_pastoral_rate_limit
  WHERE  remetente_id IS NOT DISTINCT FROM v_remetente_id
    AND  remetente_user_id IS NOT DISTINCT FROM v_remetente_user
    AND  paroquia_id  = p_paroquia_id;

  IF v_disparos_hora >= c_max_hora THEN
    RETURN jsonb_build_object(
      'ok',    false,
      'error', format('Limite de %s disparos por hora atingido. Aguarde antes de enviar novamente.', c_max_hora)
    );
  END IF;

  SELECT nome INTO v_paroquia_nome FROM paroquias WHERE id = p_paroquia_id;

  SELECT val INTO v_wa_secret FROM _push_config WHERE key = 'internal_wa_secret';
  IF v_wa_secret IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'WhatsApp não configurado');
  END IF;

  SELECT COUNT(*) INTO v_total
  FROM   membros m
  WHERE  m.paroquia_id       = p_paroquia_id
    AND  m.ativo             = true
    AND  m.conta_ativada     = true
    AND  m.whatsapp_opt_in   = true
    AND  nullif(btrim(m.whatsapp_telefone), '') IS NOT NULL
    AND CASE
      WHEN p_destinatario_membro_id IS NOT NULL     THEN m.id = p_destinatario_membro_id
      WHEN p_destinatario_ministerio_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM membro_ministerios mm
        WHERE  mm.membro_id     = m.id
          AND  mm.ministerio_id = p_destinatario_ministerio_id
      )
      WHEN p_destinatario_escala_id IS NOT NULL     THEN EXISTS (
        SELECT 1 FROM escala_membros em2
        WHERE  em2.membro_id = m.id
          AND  em2.escala_id = p_destinatario_escala_id
          AND  em2.ativo IS NOT FALSE
      )
      WHEN p_destinatario_atuacao_id IS NOT NULL    THEN EXISTS (
        SELECT 1 FROM membro_atuacoes ma
        WHERE  ma.membro_id  = m.id
          AND  ma.atuacao_id = p_destinatario_atuacao_id
      )
      ELSE true
    END;

  IF v_total = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Nenhum membro elegível encontrado para este filtro. Verifique consentimento, conta ativada e telefone.');
  END IF;

  IF v_total > c_max_dest THEN
    RETURN jsonb_build_object(
      'ok',    false,
      'error', format('O disparo atingiria %s destinatários, acima do limite de %s. Use segmentação por função, atuação ou escala.', v_total, c_max_dest)
    );
  END IF;

  INSERT INTO comunicacao_pastoral_rate_limit (remetente_id, remetente_user_id, paroquia_id)
  VALUES (v_remetente_id, v_remetente_user, p_paroquia_id);

  INSERT INTO comunicacao_pastoral_mensagens (
    paroquia_id, remetente_id, remetente_user_id, remetente_nome, mensagem,
    destinatario_membro_id, destinatario_ministerio_id, destinatario_escala_id, destinatario_atuacao_id
  ) VALUES (
    p_paroquia_id, v_remetente_id, v_remetente_user, v_remetente_nome, p_mensagem,
    p_destinatario_membro_id, p_destinatario_ministerio_id, p_destinatario_escala_id, p_destinatario_atuacao_id
  )
  RETURNING id INTO v_mensagem_id;

  v_url   := _cfg_supabase_url() || '/functions/v1/send-whatsapp';
  v_total := 0;

  FOR v_membro IN
    SELECT m.id, m.nome
    FROM   membros m
    WHERE  m.paroquia_id       = p_paroquia_id
      AND  m.ativo             = true
      AND  m.conta_ativada     = true
      AND  m.whatsapp_opt_in   = true
      AND  nullif(btrim(m.whatsapp_telefone), '') IS NOT NULL
      AND CASE
        WHEN p_destinatario_membro_id IS NOT NULL     THEN m.id = p_destinatario_membro_id
        WHEN p_destinatario_ministerio_id IS NOT NULL THEN EXISTS (
          SELECT 1 FROM membro_ministerios mm
          WHERE  mm.membro_id     = m.id
            AND  mm.ministerio_id = p_destinatario_ministerio_id
        )
        WHEN p_destinatario_escala_id IS NOT NULL     THEN EXISTS (
          SELECT 1 FROM escala_membros em2
          WHERE  em2.membro_id = m.id
            AND  em2.escala_id = p_destinatario_escala_id
            AND  em2.ativo IS NOT FALSE
        )
        WHEN p_destinatario_atuacao_id IS NOT NULL    THEN EXISTS (
          SELECT 1 FROM membro_atuacoes ma
          WHERE  ma.membro_id  = m.id
            AND  ma.atuacao_id = p_destinatario_atuacao_id
        )
        ELSE true
      END
  LOOP
    INSERT INTO comunicacao_pastoral_destinatarios (mensagem_id, membro_id)
    VALUES (v_mensagem_id, v_membro.id)
    ON CONFLICT (mensagem_id, membro_id) DO NOTHING;

    v_payload := jsonb_build_object(
      'membro_id',     v_membro.id,
      'paroquia_id',   p_paroquia_id,
      'evento_tipo',   'aviso_pastoral',
      'evento_ref_id', v_mensagem_id,
      'context', jsonb_build_object(
        'nome_membro',   v_membro.nome,
        'paroquia_nome', v_paroquia_nome,
        'mensagem',      p_mensagem,
        'remetente',     v_remetente_nome
      )
    );

    PERFORM net.http_post(
      url     := v_url,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || _cfg_anon_key(),
        'X-Wa-Secret',   v_wa_secret
      ),
      body    := v_payload
    );

    v_total := v_total + 1;
  END LOOP;

  UPDATE comunicacao_pastoral_mensagens
  SET    total_destinatarios = v_total
  WHERE  id = v_mensagem_id;

  RETURN jsonb_build_object(
    'ok',          true,
    'mensagem_id', v_mensagem_id,
    'total',       v_total
  );
END;
$$;

REVOKE ALL ON FUNCTION public.coord_enviar_aviso_pastoral(uuid, text, uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.coord_enviar_aviso_pastoral(uuid, text, uuid, uuid, uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.coord_enviar_aviso_pastoral(uuid, text, uuid, uuid, uuid, uuid) TO authenticated;


$mig$;

  -- A assinatura antiga não pode coexistir com a nova (que possui 6 argumentos,
  -- sendo o sexto DEFAULT NULL).
  SELECT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'coord_enviar_aviso_pastoral'
      AND p.pronargs = 5
      AND p.proargtypes = '2950 25 2950 2950 2950'::oidvector
  ) INTO v_old_exists;

  ASSERT NOT v_old_exists,
    'T257-01 FAIL: assinatura antiga de 5 argumentos ainda existe';

  SELECT p.oid
    INTO v_new_oid
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'coord_enviar_aviso_pastoral'
    AND p.pronargs = 6
    AND p.pronargdefaults = 4;

  ASSERT v_new_oid IS NOT NULL,
    'T257-02 FAIL: RPC de 6 argumentos com quatro defaults não encontrada';

  ASSERT has_function_privilege('authenticated', v_new_oid, 'EXECUTE'),
    'T257-03 FAIL: authenticated não possui EXECUTE na nova RPC';

  ASSERT NOT has_function_privilege('anon', v_new_oid, 'EXECUTE'),
    'T257-04 FAIL: anon/PUBLIC ainda possui EXECUTE na nova RPC';

  SELECT pg_get_constraintdef(c.oid)
    INTO v_constraint
  FROM pg_constraint c
  WHERE c.conrelid = 'public.comunicacao_pastoral_mensagens'::regclass
    AND c.conname = 'chk_apenas_um_segmento';

  ASSERT v_constraint IS NOT NULL
     AND position('destinatario_atuacao_id' IN v_constraint) > 0,
    'T257-05 FAIL: chk_apenas_um_segmento não contempla destinatario_atuacao_id';

  ASSERT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'comunicacao_pastoral_mensagens'
      AND column_name = 'destinatario_atuacao_id'
      AND data_type = 'uuid'
  ), 'T257-06 FAIL: coluna destinatario_atuacao_id não existe como UUID';

  ASSERT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'public.comunicacao_pastoral_mensagens'::regclass
      AND c.contype = 'f'
      AND a.attname = 'destinatario_atuacao_id'
      AND c.confrelid = 'public.atuacoes_pastorais'::regclass
  ), 'T257-07 FAIL: FK de destinatario_atuacao_id para atuacoes_pastorais não encontrada';

  ASSERT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = v_new_oid
      AND prosecdef
      AND proconfig @> ARRAY['search_path=public, pg_temp']
  ), 'T257-08 FAIL: RPC SECURITY DEFINER sem search_path fixo';

  

  RAISE EXCEPTION 'ENSAIO_OK_ROLLBACK: guarda passou, migration 257 aplicada e 8/8 testes passaram; tudo revertido.';
END
$do$;
