-- Migration 254 — Comunicados pastorais: permitir o acesso de responsável (sem ficha de membro)
--
-- Problema: coord_enviar_aviso_pastoral exigia uma FICHA de membro com acesso de
-- coordenação. A tela Comunicados já libera os papéis coordenador/admin_paroquial/
-- super_admin (user_roles), mas o login de responsável da paróquia não tem ficha de
-- membro e recebia "Sem permissão para enviar avisos pastorais".
--
-- Solução (nada é afrouxado para quem não tem papel na paróquia do aviso):
--   * a função continua aceitando fichas auxiliar/vice/coordenador/administrador;
--   * passa a aceitar também user_roles super_admin/admin_paroquial/coordenador
--     NA PARÓQUIA do aviso;
--   * remetente sem ficha é registrado por remetente_user_id + remetente_nome
--     (remetente_id passa a aceitar NULL); limite de 3 disparos/hora vale por remetente;
--   * políticas de leitura do histórico para esses papéis;
--   * search_path fixo na função;
--   * corrige erro latente da versão 176: filtrava membro_ministerios.ativo, coluna que
--     não existe ("column mm.ativo does not exist" em QUALQUER envio).
-- Nada muda para destinatários, consentimento (opt-in) nem para o envio em si.
-- Idempotente.

ALTER TABLE public.comunicacao_pastoral_mensagens
  ALTER COLUMN remetente_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS remetente_user_id UUID,
  ADD COLUMN IF NOT EXISTS remetente_nome    TEXT;

ALTER TABLE public.comunicacao_pastoral_rate_limit
  ALTER COLUMN remetente_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS remetente_user_id UUID;

DO $$ BEGIN
  ALTER TABLE public.comunicacao_pastoral_mensagens
    ADD CONSTRAINT chk_cp_remetente CHECK (remetente_id IS NOT NULL OR remetente_user_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.comunicacao_pastoral_rate_limit
    ADD CONSTRAINT chk_cp_rate_remetente CHECK (remetente_id IS NOT NULL OR remetente_user_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_cp_rate_limit_remetente_user
  ON public.comunicacao_pastoral_rate_limit (remetente_user_id, paroquia_id, criado_em DESC)
  WHERE remetente_user_id IS NOT NULL;

-- Histórico visível também para os papéis de user_roles (somente leitura).
DROP POLICY IF EXISTS "roles_select_mensagens" ON public.comunicacao_pastoral_mensagens;
CREATE POLICY "roles_select_mensagens" ON public.comunicacao_pastoral_mensagens
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id     = auth.uid()
        AND ur.paroquia_id = comunicacao_pastoral_mensagens.paroquia_id
        AND ur.role IN ('super_admin','admin_paroquial','coordenador')
    )
  );

DROP POLICY IF EXISTS "roles_select_destinatarios" ON public.comunicacao_pastoral_destinatarios;
CREATE POLICY "roles_select_destinatarios" ON public.comunicacao_pastoral_destinatarios
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM   public.comunicacao_pastoral_mensagens cpm
      JOIN   public.user_roles ur ON ur.user_id = auth.uid()
               AND ur.paroquia_id = cpm.paroquia_id
               AND ur.role IN ('super_admin','admin_paroquial','coordenador')
      WHERE  cpm.id = comunicacao_pastoral_destinatarios.mensagem_id
    )
  );

CREATE OR REPLACE FUNCTION coord_enviar_aviso_pastoral(
  p_paroquia_id                uuid,
  p_mensagem                   text,
  p_destinatario_membro_id     uuid DEFAULT NULL,
  p_destinatario_ministerio_id uuid DEFAULT NULL,
  p_destinatario_escala_id     uuid DEFAULT NULL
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
  v_link           text := 'https://lumenpastoral.com.br/portal-membro/home';
  c_max_dest       constant int := 200;
  c_max_hora       constant int := 3;
BEGIN
  -- 1) Ficha de membro com acesso de coordenação (regra original).
  SELECT m.id, m.nome INTO v_remetente_id, v_remetente_nome
  FROM   membros m
  WHERE  m.auth_user_id = auth.uid()
    AND  m.paroquia_id  = p_paroquia_id
    AND  m.tipo_acesso  IN ('auxiliar','vice','coordenador','administrador')
    AND  m.ativo        = true
  LIMIT 1;

  -- 2) Acesso de responsável sem ficha de membro (mesmos papéis que a tela
  --    Comunicados já autoriza): user_roles na paróquia do aviso.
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
    AND  m.whatsapp_telefone IS NOT NULL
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
      ELSE true
    END;

  IF v_total > c_max_dest THEN
    RETURN jsonb_build_object(
      'ok',    false,
      'error', format('O disparo atingiria %s destinatários, acima do limite de %s. Use segmentação por ministério ou escala.', v_total, c_max_dest)
    );
  END IF;

  INSERT INTO comunicacao_pastoral_rate_limit (remetente_id, remetente_user_id, paroquia_id)
  VALUES (v_remetente_id, v_remetente_user, p_paroquia_id);

  INSERT INTO comunicacao_pastoral_mensagens (
    paroquia_id, remetente_id, remetente_user_id, remetente_nome, mensagem,
    destinatario_membro_id, destinatario_ministerio_id, destinatario_escala_id
  ) VALUES (
    p_paroquia_id, v_remetente_id, v_remetente_user, v_remetente_nome, p_mensagem,
    p_destinatario_membro_id, p_destinatario_ministerio_id, p_destinatario_escala_id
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
      AND  m.whatsapp_telefone IS NOT NULL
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
      body    := v_payload          -- fix: era v_payload::text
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

GRANT EXECUTE ON FUNCTION coord_enviar_aviso_pastoral(uuid, text, uuid, uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
