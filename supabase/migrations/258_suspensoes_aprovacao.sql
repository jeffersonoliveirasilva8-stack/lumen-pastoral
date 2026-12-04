-- ============================================================
-- Migration 258: Fluxo de aprovação de suspensões por ausência (FASE 6C)
-- Data: 2026-12-03
--
-- OBJETIVO
--   Nenhuma suspensão por ausências é aplicada sem decisão humana.
--   O cálculo automático passa a registrar um PEDIDO (status 'pendente');
--   o membro só fica suspenso de fato quando um decisor autorizado aprova.
--
-- MODELO (reaproveita membro_decisoes_presenca, migration 189)
--   Suspensão efetiva  = tipo 'suspensao' AND ativa AND status 'aprovada'
--   Pedido pendente    = tipo 'suspensao' AND status 'pendente'  (ativa = false)
--   Pedido rejeitado   = tipo 'suspensao' AND status 'rejeitada' (ativa = false)
--   Suspensão retirada = ativa = false + encerrada_* + linha 'restabelecimento'
--   Legado             = suspensões criadas antes desta migration: continuam
--                        em vigor, origem 'legado_automatica', sem aprovação.
--
-- QUEM DECIDE (_pode_decidir_suspensao) — validado no banco
--   * nunca sobre si mesmo
--   * admin_paroquial da MESMA paróquia do membro  -> qualquer membro
--   * coordenador (user_roles 'coordenador' OU linha ativa em coordenadores
--     ligada ao seu membro) -> só membros que compartilhem ao menos um
--     ministério (membro_ministerios) com o próprio coordenador
--   * nenhum escopo identificável -> nega
--   _portal_is_admin NÃO é alterado; 'lider' e auxiliares não decidem.
--
-- IDEMPOTENTE: sim. NÃO aplicar em produção sem autorização.
-- REQUER: 009 (audit), 189 (FASE 6C), _notify_coordenacao.
-- ============================================================

-- ══════════════════════════════════════════════════════════════
-- 1. Colunas novas
-- ══════════════════════════════════════════════════════════════

ALTER TABLE public.membro_decisoes_presenca
  ADD COLUMN IF NOT EXISTS status              TEXT        NOT NULL DEFAULT 'aprovada',
  ADD COLUMN IF NOT EXISTS origem              TEXT,
  ADD COLUMN IF NOT EXISTS criterio            JSONB,
  ADD COLUMN IF NOT EXISTS criterio_atual      JSONB,
  ADD COLUMN IF NOT EXISTS criterio_atendido   BOOLEAN,
  ADD COLUMN IF NOT EXISTS reavaliado_em       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS decidido_por        UUID        REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS decidido_em         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS decisao_justificativa TEXT,
  ADD COLUMN IF NOT EXISTS encerrada_por       UUID        REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS encerrada_em        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS encerrada_motivo    TEXT,
  ADD COLUMN IF NOT EXISTS suspensao_id        UUID        REFERENCES public.membro_decisoes_presenca(id),
  ADD COLUMN IF NOT EXISTS revisada_por        UUID        REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS revisada_em         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revisao_justificativa TEXT;

-- Backfill (não altera ativa/tipo/motivo/imune_ate: estado atual preservado)
UPDATE public.membro_decisoes_presenca
   SET origem = CASE WHEN tipo = 'suspensao' THEN 'legado_automatica' ELSE 'manual' END
 WHERE origem IS NULL;

ALTER TABLE public.membro_decisoes_presenca
  ALTER COLUMN origem SET DEFAULT 'automatica',
  ALTER COLUMN origem SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE public.membro_decisoes_presenca
    ADD CONSTRAINT membro_decisoes_status_chk CHECK (status IN ('pendente','aprovada','rejeitada'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.membro_decisoes_presenca
    ADD CONSTRAINT membro_decisoes_origem_chk CHECK (origem IN ('automatica','manual','legado_automatica'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Pedido pendente nunca pode estar ativo (ativa = suspensão efetiva)
DO $$ BEGIN
  ALTER TABLE public.membro_decisoes_presenca
    ADD CONSTRAINT membro_decisoes_pendente_inativa_chk
    CHECK (status = 'aprovada' OR ativa = false);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- No máximo 1 pedido pendente por membro
CREATE UNIQUE INDEX IF NOT EXISTS uq_suspensao_pendente
  ON public.membro_decisoes_presenca (paroquia_id, membro_id)
  WHERE tipo = 'suspensao' AND status = 'pendente';

CREATE INDEX IF NOT EXISTS idx_decisoes_paroquia_tipo
  ON public.membro_decisoes_presenca (paroquia_id, tipo, status);

-- ══════════════════════════════════════════════════════════════
-- 2. Quem pode decidir (interno — não exposto ao cliente)
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public._pode_decidir_suspensao(p_membro_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid         UUID := auth.uid();
  v_paroquia_id UUID;
  v_alvo_auth   UUID;
  v_meu_membro  UUID;
  v_coord       BOOLEAN;
BEGIN
  IF v_uid IS NULL OR p_membro_id IS NULL THEN RETURN false; END IF;

  SELECT paroquia_id, auth_user_id INTO v_paroquia_id, v_alvo_auth
    FROM public.membros WHERE id = p_membro_id;
  IF v_paroquia_id IS NULL THEN RETURN false; END IF;

  -- Ninguém decide sobre si mesmo
  IF v_alvo_auth IS NOT NULL AND v_alvo_auth = v_uid THEN RETURN false; END IF;

  -- Administrador Paroquial: toda a própria paróquia (e só ela)
  IF EXISTS (
    SELECT 1 FROM public.user_roles ur
     WHERE ur.user_id = v_uid AND ur.paroquia_id = v_paroquia_id
       AND ur.role = 'admin_paroquial'
  ) THEN
    RETURN true;
  END IF;

  -- Ficha de membro do próprio usuário, na mesma paróquia
  SELECT id INTO v_meu_membro FROM public.membros
   WHERE auth_user_id = v_uid AND paroquia_id = v_paroquia_id AND ativo = true
   LIMIT 1;
  IF v_meu_membro IS NULL OR v_meu_membro = p_membro_id THEN RETURN false; END IF;

  -- Coordenador: papel no banco OU linha ativa em coordenadores ligada ao seu membro
  v_coord := EXISTS (
    SELECT 1 FROM public.user_roles ur
     WHERE ur.user_id = v_uid AND ur.paroquia_id = v_paroquia_id AND ur.role = 'coordenador'
  ) OR EXISTS (
    SELECT 1 FROM public.coordenadores c
     WHERE c.membro_id = v_meu_membro AND c.paroquia_id = v_paroquia_id AND c.ativo = true
  );
  IF NOT v_coord THEN RETURN false; END IF;

  -- Escopo: ao menos um ministério (da mesma paróquia) em comum
  RETURN EXISTS (
    SELECT 1
      FROM public.membro_ministerios mine
      JOIN public.membro_ministerios alvo ON alvo.ministerio_id = mine.ministerio_id
      JOIN public.ministerios mi ON mi.id = mine.ministerio_id
     WHERE mine.membro_id = v_meu_membro
       AND alvo.membro_id = p_membro_id
       AND mi.paroquia_id = v_paroquia_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public._pode_decidir_suspensao(UUID) FROM PUBLIC, anon, authenticated;

-- Quem pode disparar a reavaliação (só cria pedidos/sinalizações, nunca suspende)
CREATE OR REPLACE FUNCTION public._pode_avaliar_suspensoes(p_paroquia_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public._portal_is_admin(p_paroquia_id)
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
       WHERE ur.user_id = auth.uid() AND ur.paroquia_id = p_paroquia_id
         AND ur.role IN ('admin_paroquial','coordenador'))
    OR EXISTS (
      SELECT 1 FROM public.coordenadores c
        JOIN public.membros m ON m.id = c.membro_id
       WHERE m.auth_user_id = auth.uid() AND m.paroquia_id = p_paroquia_id
         AND c.paroquia_id = p_paroquia_id AND c.ativo = true)
  )
$$;

REVOKE ALL ON FUNCTION public._pode_avaliar_suspensoes(UUID) FROM PUBLIC, anon, authenticated;

-- ══════════════════════════════════════════════════════════════
-- 3. Avaliação do critério (mesma regra da 189)
-- ══════════════════════════════════════════════════════════════
-- Janela: max(hoje-45d, dia seguinte ao último restabelecimento,
-- dia seguinte à última rejeição). >=3 convocações, >=2 ausências, taxa >=50%.

CREATE OR REPLACE FUNCTION public._suspensao_avaliar_criterio(
  p_paroquia_id UUID, p_membro_id UUID
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inicio DATE;
  v_total  INTEGER;
  v_aus    INTEGER;
  v_taxa   NUMERIC;
BEGIN
  SELECT GREATEST(
           CURRENT_DATE - 45,
           COALESCE((SELECT max(criado_em::date) + 1 FROM public.membro_decisoes_presenca
                      WHERE membro_id = p_membro_id AND paroquia_id = p_paroquia_id
                        AND tipo = 'restabelecimento'), DATE '1970-01-01'),
           COALESCE((SELECT max(decidido_em::date) + 1 FROM public.membro_decisoes_presenca
                      WHERE membro_id = p_membro_id AND paroquia_id = p_paroquia_id
                        AND tipo = 'suspensao' AND status = 'rejeitada'), DATE '1970-01-01')
         ) INTO v_inicio;

  SELECT
    COUNT(*) FILTER (WHERE presenca IN ('presente','atrasado','faltou','ausente','justificou')),
    COUNT(*) FILTER (WHERE presenca IN ('faltou','ausente','justificou'))
    INTO v_total, v_aus
    FROM public.historico_participacoes
   WHERE membro_id = p_membro_id AND paroquia_id = p_paroquia_id
     AND data >= v_inicio AND data <= CURRENT_DATE AND anulada = false;

  v_taxa := CASE WHEN v_total > 0 THEN v_aus::numeric / v_total ELSE 0 END;

  RETURN jsonb_build_object(
    'janela_dias', 45,
    'janela_inicio', v_inicio,
    'convocacoes', v_total,
    'ausencias', v_aus,
    'taxa_ausencia', round(v_taxa, 2),
    'minimo_convocacoes', 3,
    'minimo_ausencias', 2,
    'taxa_minima', 0.5,
    'atende', (v_total >= 3 AND v_aus >= 2 AND v_taxa >= 0.5)
  );
END;
$$;

REVOKE ALL ON FUNCTION public._suspensao_avaliar_criterio(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ══════════════════════════════════════════════════════════════
-- 3b. Histórico imutável: membro_suspensao_eventos
-- ══════════════════════════════════════════════════════════════
-- Registro complementar e confiável (o audit_logs continua existindo). Só INSERT,
-- feito pelas RPCs na MESMA transação da decisão: se o registro falhar, a decisão
-- inteira é desfeita (nenhum EXCEPTION engole o erro). UPDATE, DELETE e TRUNCATE são
-- barrados por trigger e por privilégios. Sem FKs de propósito: o histórico sobrevive
-- mesmo que o membro/decisão seja removido por outro caminho.
-- LIMITE CONHECIDO: a imutabilidade vale para qualquer cliente e para a aplicação (gatilho +
-- privilégios + RLS). Um superusuário/dono do banco ainda pode desabilitar o gatilho
-- (ALTER TABLE ... DISABLE TRIGGER) ou alterar privilégios; isso não é impedível por SQL, mas
-- deixa rastro em log do Postgres. Não tratar como garantia absoluta.

CREATE TABLE IF NOT EXISTS public.membro_suspensao_eventos (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  paroquia_id  UUID        NOT NULL,
  membro_id    UUID        NOT NULL,
  decisao_id   UUID        NOT NULL,
  evento       TEXT        NOT NULL
               CHECK (evento IN ('criada','aprovada','rejeitada','mantida','reavaliada','retirada')),
  ator_user_id UUID,
  ator_papel   TEXT        NOT NULL,
  justificativa TEXT,
  detalhes     JSONB       NOT NULL DEFAULT '{}'::jsonb,
  criado_em    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_susp_eventos_membro  ON public.membro_suspensao_eventos (paroquia_id, membro_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_susp_eventos_decisao ON public.membro_suspensao_eventos (decisao_id, criado_em);

ALTER TABLE public.membro_suspensao_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membro_suspensao_eventos FORCE ROW LEVEL SECURITY;

-- Nenhum acesso direto por clientes: leitura só via coord_listar_eventos_suspensao
-- (que aplica o escopo de paróquia/função); escrita só pelas RPCs SECURITY DEFINER.
REVOKE ALL ON public.membro_suspensao_eventos FROM PUBLIC, anon, authenticated;
-- service_role (chave de servidor) também não grava direto: só as RPCs (dono da função) inserem.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.membro_suspensao_eventos FROM service_role;
  END IF;
END $$;
DROP POLICY IF EXISTS susp_eventos_sem_acesso_direto ON public.membro_suspensao_eventos;
CREATE POLICY susp_eventos_sem_acesso_direto ON public.membro_suspensao_eventos
  FOR ALL TO authenticated, anon USING (false) WITH CHECK (false);

CREATE OR REPLACE FUNCTION public._trg_susp_eventos_somente_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'historico_suspensao_imutavel' USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS trg_susp_eventos_no_update_delete ON public.membro_suspensao_eventos;
CREATE TRIGGER trg_susp_eventos_no_update_delete
  BEFORE UPDATE OR DELETE ON public.membro_suspensao_eventos
  FOR EACH ROW EXECUTE FUNCTION public._trg_susp_eventos_somente_insert();

DROP TRIGGER IF EXISTS trg_susp_eventos_no_truncate ON public.membro_suspensao_eventos;
CREATE TRIGGER trg_susp_eventos_no_truncate
  BEFORE TRUNCATE ON public.membro_suspensao_eventos
  FOR EACH STATEMENT EXECUTE FUNCTION public._trg_susp_eventos_somente_insert();

CREATE OR REPLACE FUNCTION public._registrar_evento_suspensao(
  p_decisao_id UUID, p_membro_id UUID, p_paroquia_id UUID,
  p_evento TEXT, p_justificativa TEXT DEFAULT NULL, p_detalhes JSONB DEFAULT '{}'::jsonb
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_papel TEXT;
  v_id    UUID;
BEGIN
  v_papel := CASE
    WHEN v_uid IS NULL THEN 'sistema'
    WHEN EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid
                  AND ur.paroquia_id = p_paroquia_id AND ur.role = 'admin_paroquial') THEN 'admin_paroquial'
    WHEN EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid
                  AND ur.paroquia_id = p_paroquia_id AND ur.role = 'coordenador') THEN 'coordenador'
    WHEN EXISTS (SELECT 1 FROM public.coordenadores c JOIN public.membros m ON m.id = c.membro_id
                  WHERE m.auth_user_id = v_uid AND c.paroquia_id = p_paroquia_id AND c.ativo) THEN 'coordenador'
    ELSE 'outro'
  END;
  -- Sem EXCEPTION aqui de propósito: qualquer falha propaga e desfaz a decisão.
  INSERT INTO public.membro_suspensao_eventos
    (paroquia_id, membro_id, decisao_id, evento, ator_user_id, ator_papel, justificativa, detalhes)
  VALUES (p_paroquia_id, p_membro_id, p_decisao_id, p_evento, v_uid, v_papel,
          NULLIF(btrim(COALESCE(p_justificativa,'')), ''), COALESCE(p_detalhes, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public._registrar_evento_suspensao(UUID,UUID,UUID,TEXT,TEXT,JSONB) FROM PUBLIC, anon, authenticated;

-- Linha de base: suspensões/restabelecimentos que já existiam ganham o evento de origem
-- (data original; ator = quem disparou o cálculo na época). Idempotente.
INSERT INTO public.membro_suspensao_eventos
  (paroquia_id, membro_id, decisao_id, evento, ator_user_id, ator_papel, justificativa, detalhes, criado_em)
SELECT d.paroquia_id, d.membro_id, d.id,
       CASE WHEN d.tipo = 'suspensao' THEN 'criada' ELSE 'retirada' END,
       d.criado_por, 'sistema', d.motivo,
       jsonb_build_object('origem', d.origem, 'baseline_migration_258', true,
                          'sem_aprovacao_registrada', d.tipo = 'suspensao'),
       d.criado_em
  FROM public.membro_decisoes_presenca d
 WHERE NOT EXISTS (SELECT 1 FROM public.membro_suspensao_eventos e WHERE e.decisao_id = d.id);

-- ══════════════════════════════════════════════════════════════
-- 4. coord_calcular_suspensoes_fase6c — agora só PEDE (nunca suspende)
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.coord_calcular_suspensoes_fase6c(p_paroquia_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_id   UUID := auth.uid();
  v_membro    RECORD;
  v_crit      JSONB;
  v_atende    BOOLEAN;
  v_imune_ate DATE;
  v_efetiva   RECORD;
  v_pendente  RECORD;
  v_nova_id   UUID;
  v_novos     INTEGER := 0;
  v_sinaliz   INTEGER := 0;
BEGIN
  IF v_auth_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;
  IF NOT public._pode_avaliar_suspensoes(p_paroquia_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_paroquia_id::text));

  FOR v_membro IN
    SELECT id, nome FROM public.membros WHERE paroquia_id = p_paroquia_id AND ativo = true
  LOOP
    v_crit   := public._suspensao_avaliar_criterio(p_paroquia_id, v_membro.id);
    v_atende := (v_crit ->> 'atende')::boolean;
    v_nova_id := NULL;

    -- (a) Já suspenso (efetiva ou legado): só reavalia e sinaliza. NUNCA remove.
    SELECT id, criterio_atendido, origem INTO v_efetiva
      FROM public.membro_decisoes_presenca
     WHERE membro_id = v_membro.id AND paroquia_id = p_paroquia_id
       AND tipo = 'suspensao' AND ativa = true AND status = 'aprovada';
    IF FOUND THEN
      -- Suspensão manual / por outro motivo: o critério de ausências não se aplica; intocada.
      IF v_efetiva.origem = 'manual' THEN CONTINUE; END IF;
      IF v_efetiva.criterio_atendido IS DISTINCT FROM v_atende THEN
        UPDATE public.membro_decisoes_presenca
           SET criterio_atendido = v_atende, criterio_atual = v_crit, reavaliado_em = now()
         WHERE id = v_efetiva.id;
        PERFORM public._registrar_evento_suspensao(v_efetiva.id, v_membro.id, p_paroquia_id, 'reavaliada', NULL,
          jsonb_build_object('criterio_atendido', v_atende, 'criterio', v_crit));
        IF NOT v_atende THEN
          v_sinaliz := v_sinaliz + 1;
          PERFORM public._notify_coordenacao(
            p_paroquia_id,
            'Suspensão precisa de reavaliação',
            format('%s está suspenso(a), mas não atinge mais o critério de ausências. A suspensão foi mantida; a coordenação decide se retira.', v_membro.nome),
            'alerta', '/suspensoes');
        END IF;
      END IF;
      CONTINUE;
    END IF;

    -- (b) Já há pedido pendente: atualiza a situação do critério
    SELECT id, criterio_atendido INTO v_pendente
      FROM public.membro_decisoes_presenca
     WHERE membro_id = v_membro.id AND paroquia_id = p_paroquia_id
       AND tipo = 'suspensao' AND status = 'pendente';
    IF FOUND THEN
      IF v_pendente.criterio_atendido IS DISTINCT FROM v_atende THEN
        UPDATE public.membro_decisoes_presenca
           SET criterio_atendido = v_atende, criterio_atual = v_crit, reavaliado_em = now()
         WHERE id = v_pendente.id;
        PERFORM public._registrar_evento_suspensao(v_pendente.id, v_membro.id, p_paroquia_id, 'reavaliada', NULL,
          jsonb_build_object('criterio_atendido', v_atende, 'criterio', v_crit));
        IF NOT v_atende THEN
          v_sinaliz := v_sinaliz + 1;
          PERFORM public._notify_coordenacao(
            p_paroquia_id,
            'Pedido de suspensão deixou de atender o critério',
            format('O pedido de suspensão de %s não atinge mais o critério de ausências. Avalie antes de decidir.', v_membro.nome),
            'alerta', '/suspensoes');
        END IF;
      END IF;
      CONTINUE;
    END IF;

    -- (c) Imunidade vigente (restabelecimento recente)
    SELECT imune_ate INTO v_imune_ate
      FROM public.membro_decisoes_presenca
     WHERE membro_id = v_membro.id AND paroquia_id = p_paroquia_id
       AND tipo = 'restabelecimento' AND ativa = true
     ORDER BY criado_em DESC LIMIT 1;
    IF v_imune_ate IS NOT NULL AND v_imune_ate >= CURRENT_DATE THEN CONTINUE; END IF;

    IF NOT v_atende THEN CONTINUE; END IF;

    -- (d) Registra o PEDIDO. O membro NÃO fica suspenso até a aprovação.
    INSERT INTO public.membro_decisoes_presenca
      (paroquia_id, membro_id, tipo, motivo, imune_ate, ativa, criado_por,
       status, origem, criterio, criterio_atual, criterio_atendido, reavaliado_em)
    VALUES (
      p_paroquia_id, v_membro.id, 'suspensao',
      format('Taxa de ausência: %s/%s convocações na janela de 45 dias',
             v_crit ->> 'ausencias', v_crit ->> 'convocacoes'),
      NULL, false, v_auth_id,
      'pendente', 'automatica', v_crit, v_crit, true, now())
    ON CONFLICT (paroquia_id, membro_id) WHERE tipo = 'suspensao' AND status = 'pendente'
      DO NOTHING
    RETURNING id INTO v_nova_id;

    IF v_nova_id IS NOT NULL THEN
      v_novos := v_novos + 1;
      PERFORM public._registrar_evento_suspensao(v_nova_id, v_membro.id, p_paroquia_id, 'criada', NULL,
        jsonb_build_object('origem', 'automatica', 'criterio', v_crit));
      PERFORM public._notify_coordenacao(
        p_paroquia_id,
        'Pedido de suspensão aguardando aprovação',
        format('%s atingiu o critério de ausências (%s/%s convocações em 45 dias). Nada foi aplicado: a coordenação precisa aprovar ou rejeitar.',
               v_membro.nome, v_crit ->> 'ausencias', v_crit ->> 'convocacoes'),
        'alerta', '/suspensoes');
    END IF;
  END LOOP;

  RETURN jsonb_build_object('success', true,
    'novos_pedidos', v_novos, 'sinalizadas_reavaliacao', v_sinaliz,
    'novos_suspensos', 0);
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_calcular_suspensoes_fase6c(UUID) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 5. coord_decidir_suspensao — aprovar / rejeitar (atômico)
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.coord_decidir_suspensao(
  p_decisao_id   UUID,
  p_aprovar      BOOLEAN,
  p_justificativa TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_row  public.membro_decisoes_presenca%ROWTYPE;
  v_just TEXT := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;
  IF p_aprovar IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'decisao_invalida');
  END IF;

  SELECT * INTO v_row FROM public.membro_decisoes_presenca
   WHERE id = p_decisao_id AND tipo = 'suspensao' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'pedido_nao_encontrado');
  END IF;

  IF NOT public._pode_decidir_suspensao(v_row.membro_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  IF v_row.status <> 'pendente' THEN
    RETURN jsonb_build_object('success', false, 'error', 'pedido_ja_decidido', 'status', v_row.status);
  END IF;

  IF NOT p_aprovar AND (v_just IS NULL OR length(v_just) < 5) THEN
    RETURN jsonb_build_object('success', false, 'error', 'justificativa_obrigatoria');
  END IF;

  IF p_aprovar THEN
    IF EXISTS (SELECT 1 FROM public.membro_decisoes_presenca
                WHERE membro_id = v_row.membro_id AND paroquia_id = v_row.paroquia_id
                  AND ativa = true AND tipo = 'suspensao') THEN
      RETURN jsonb_build_object('success', false, 'error', 'membro_ja_suspenso');
    END IF;

    -- encerra imunidade vigente (restabelecimento) e efetiva a suspensão, na mesma transação
    UPDATE public.membro_decisoes_presenca
       SET ativa = false
     WHERE membro_id = v_row.membro_id AND paroquia_id = v_row.paroquia_id
       AND tipo = 'restabelecimento' AND ativa = true;

    UPDATE public.membro_decisoes_presenca
       SET status = 'aprovada', ativa = true,
           decidido_por = v_uid, decidido_em = now(), decisao_justificativa = v_just
     WHERE id = v_row.id;
  ELSE
    UPDATE public.membro_decisoes_presenca
       SET status = 'rejeitada', ativa = false,
           decidido_por = v_uid, decidido_em = now(), decisao_justificativa = v_just
     WHERE id = v_row.id;
  END IF;

  -- Histórico na mesma transação: se falhar, a decisão inteira é desfeita.
  PERFORM public._registrar_evento_suspensao(v_row.id, v_row.membro_id, v_row.paroquia_id,
    CASE WHEN p_aprovar THEN 'aprovada' ELSE 'rejeitada' END, v_just,
    jsonb_build_object('criterio', v_row.criterio, 'criterio_atendido_no_momento', v_row.criterio_atendido));

  RETURN jsonb_build_object('success', true,
    'status', CASE WHEN p_aprovar THEN 'aprovada' ELSE 'rejeitada' END);
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_decidir_suspensao(UUID, BOOLEAN, TEXT) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 6. coord_restabelecer_membro_presenca — retirar suspensão (decisão registrada)
-- ══════════════════════════════════════════════════════════════
-- Mesma assinatura (UUID, TEXT). Agora exige permissão de decisão e justificativa.
-- Preserva a linha da suspensão (histórico) e concede 45 dias de imunidade.

CREATE OR REPLACE FUNCTION public.coord_restabelecer_membro_presenca(
  p_membro_id UUID,
  p_motivo    TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid         UUID := auth.uid();
  v_paroquia_id UUID;
  v_susp_id     UUID;
  v_motivo      TEXT := NULLIF(btrim(COALESCE(p_motivo, '')), '');
  v_imune       DATE := CURRENT_DATE + 45;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  SELECT paroquia_id INTO v_paroquia_id FROM public.membros WHERE id = p_membro_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'membro_nao_encontrado');
  END IF;

  IF NOT public._pode_decidir_suspensao(p_membro_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  SELECT id INTO v_susp_id FROM public.membro_decisoes_presenca
   WHERE membro_id = p_membro_id AND paroquia_id = v_paroquia_id
     AND tipo = 'suspensao' AND ativa = true AND status = 'aprovada'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'membro_nao_suspenso');
  END IF;

  IF v_motivo IS NULL OR length(v_motivo) < 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'justificativa_obrigatoria');
  END IF;

  UPDATE public.membro_decisoes_presenca
     SET ativa = false, encerrada_por = v_uid, encerrada_em = now(), encerrada_motivo = v_motivo
   WHERE id = v_susp_id;

  INSERT INTO public.membro_decisoes_presenca
    (paroquia_id, membro_id, tipo, motivo, imune_ate, ativa, criado_por,
     status, origem, suspensao_id, decidido_por, decidido_em, decisao_justificativa)
  VALUES (v_paroquia_id, p_membro_id, 'restabelecimento', v_motivo, v_imune, true, v_uid,
          'aprovada', 'manual', v_susp_id, v_uid, now(), v_motivo);

  PERFORM public._registrar_evento_suspensao(v_susp_id, p_membro_id, v_paroquia_id, 'retirada', v_motivo,
    jsonb_build_object('imune_ate', v_imune));

  RETURN jsonb_build_object('success', true, 'imune_ate', v_imune);
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_restabelecer_membro_presenca(UUID, TEXT) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 7. coord_revisar_suspensao — registrar a revisão de uma suspensão mantida
-- ══════════════════════════════════════════════════════════════
-- Usada na lista "precisam de reavaliação" (legado ou critério não atendido):
-- registra que um decisor revisou e MANTÉM a suspensão. Não remove nada.

CREATE OR REPLACE FUNCTION public.coord_revisar_suspensao(
  p_decisao_id UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_row  public.membro_decisoes_presenca%ROWTYPE;
  v_just TEXT := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;
  SELECT * INTO v_row FROM public.membro_decisoes_presenca
   WHERE id = p_decisao_id AND tipo = 'suspensao' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'pedido_nao_encontrado');
  END IF;
  IF NOT public._pode_decidir_suspensao(v_row.membro_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;
  IF NOT (v_row.ativa AND v_row.status = 'aprovada') THEN
    RETURN jsonb_build_object('success', false, 'error', 'suspensao_nao_vigente');
  END IF;
  IF v_just IS NULL OR length(v_just) < 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'justificativa_obrigatoria');
  END IF;

  UPDATE public.membro_decisoes_presenca
     SET revisada_por = v_uid, revisada_em = now(), revisao_justificativa = v_just
   WHERE id = v_row.id;

  PERFORM public._registrar_evento_suspensao(v_row.id, v_row.membro_id, v_row.paroquia_id, 'mantida', v_just,
    jsonb_build_object('origem', v_row.origem, 'criterio_atendido', v_row.criterio_atendido));

  RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_revisar_suspensao(UUID, TEXT) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 8. coord_listar_suspensoes — lista já filtrada pelo escopo do chamador
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.coord_listar_suspensoes(p_paroquia_id UUID)
RETURNS TABLE (
  id UUID, membro_id UUID, membro_nome TEXT, funcoes TEXT[],
  status TEXT, ativa BOOLEAN, origem TEXT, motivo TEXT,
  criterio JSONB, criterio_atual JSONB, criterio_atendido BOOLEAN,
  identificada_em TIMESTAMPTZ, reavaliado_em TIMESTAMPTZ,
  decidido_por_nome TEXT, decidido_em TIMESTAMPTZ, decisao_justificativa TEXT,
  encerrada_em TIMESTAMPTZ, encerrada_por_nome TEXT, encerrada_motivo TEXT,
  imune_ate DATE,
  revisada_em TIMESTAMPTZ, revisada_por_nome TEXT, revisao_justificativa TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.id, d.membro_id, m.nome,
         (SELECT array_agg(mi.nome ORDER BY mi.nome)
            FROM public.membro_ministerios mm JOIN public.ministerios mi ON mi.id = mm.ministerio_id
           WHERE mm.membro_id = d.membro_id),
         d.status, d.ativa, d.origem, d.motivo,
         d.criterio, d.criterio_atual, d.criterio_atendido,
         d.criado_em, d.reavaliado_em,
         (SELECT p.nome_completo FROM public.profiles p WHERE p.id = d.decidido_por), d.decidido_em, d.decisao_justificativa,
         d.encerrada_em,
         (SELECT p.nome_completo FROM public.profiles p WHERE p.id = d.encerrada_por), d.encerrada_motivo,
         (SELECT r.imune_ate FROM public.membro_decisoes_presenca r
           WHERE r.suspensao_id = d.id AND r.tipo = 'restabelecimento' LIMIT 1),
         d.revisada_em,
         (SELECT p.nome_completo FROM public.profiles p WHERE p.id = d.revisada_por), d.revisao_justificativa
    FROM public.membro_decisoes_presenca d
    JOIN public.membros m ON m.id = d.membro_id
   WHERE d.paroquia_id = p_paroquia_id
     AND d.tipo = 'suspensao'
     AND public._pode_decidir_suspensao(d.membro_id)
   ORDER BY d.criado_em DESC
$$;

GRANT EXECUTE ON FUNCTION public.coord_listar_suspensoes(UUID) TO authenticated;

-- Linha do tempo de um membro, já filtrada pelo escopo de quem pergunta
CREATE OR REPLACE FUNCTION public.coord_listar_eventos_suspensao(p_membro_id UUID)
RETURNS TABLE (
  id UUID, decisao_id UUID, evento TEXT, ator_nome TEXT, ator_papel TEXT,
  justificativa TEXT, detalhes JSONB, criado_em TIMESTAMPTZ
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id, e.decisao_id, e.evento,
         (SELECT p.nome_completo FROM public.profiles p WHERE p.id = e.ator_user_id),
         e.ator_papel, e.justificativa, e.detalhes, e.criado_em
    FROM public.membro_suspensao_eventos e
   WHERE e.membro_id = p_membro_id
     AND public._pode_decidir_suspensao(e.membro_id)
   ORDER BY e.criado_em, e.id
$$;

GRANT EXECUTE ON FUNCTION public.coord_listar_eventos_suspensao(UUID) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 9. Elegibilidade: só suspensão APROVADA/vigente conta para o motor
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.coord_get_elegibilidade_presenca(p_paroquia_id UUID)
RETURNS TABLE (membro_id UUID, tipo TEXT, imune_ate DATE, motivo TEXT, criado_em TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  SELECT d.membro_id, d.tipo, d.imune_ate, d.motivo, d.criado_em
    FROM public.membro_decisoes_presenca d
   WHERE d.paroquia_id = p_paroquia_id
     AND d.ativa = true
     AND d.status = 'aprovada'
   ORDER BY d.criado_em DESC;
$$;

GRANT EXECUTE ON FUNCTION public.coord_get_elegibilidade_presenca(UUID) TO authenticated;

-- ══════════════════════════════════════════════════════════════
-- 10. RLS: leitura direta só da decisão vigente (pendentes/rejeitadas/histórico
--     passam por coord_listar_suspensoes, que aplica o escopo do decisor)
-- ══════════════════════════════════════════════════════════════

DROP POLICY IF EXISTS "decisoes_read_coord_admin" ON public.membro_decisoes_presenca;
CREATE POLICY "decisoes_read_coord_admin"
  ON public.membro_decisoes_presenca FOR SELECT TO authenticated
  USING (
    ativa = true AND status = 'aprovada'
    AND (
      public._portal_is_admin(paroquia_id)
      OR EXISTS (
        SELECT 1 FROM public.coordenadores c
        JOIN public.membros m ON m.id = c.membro_id
        WHERE m.auth_user_id = auth.uid()
          AND m.paroquia_id = membro_decisoes_presenca.paroquia_id
          AND c.ativo = true
      )
      -- coordenador só por papel no login (sem linha ligada em coordenadores): agora também
      -- pode rodar o cálculo, então precisa enxergar as suspensões vigentes no motor.
      OR EXISTS (
        SELECT 1 FROM public.user_roles ur
        WHERE ur.user_id = auth.uid()
          AND ur.paroquia_id = membro_decisoes_presenca.paroquia_id
          AND ur.role = 'coordenador'
      )
    )
  );
-- (INSERT/UPDATE diretos continuam bloqueados pelas policies da 189.)

-- ══════════════════════════════════════════════════════════════
-- 11. Imutabilidade de pedidos decididos
-- ══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public._trg_decisoes_imutaveis()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tipo = 'suspensao' AND OLD.status = 'rejeitada' THEN
    RAISE EXCEPTION 'pedido_ja_decidido' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.id <> OLD.id OR NEW.paroquia_id <> OLD.paroquia_id OR NEW.membro_id <> OLD.membro_id
     OR NEW.tipo <> OLD.tipo THEN
    RAISE EXCEPTION 'decisao_imutavel' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.tipo = 'suspensao' AND OLD.status = 'aprovada' THEN
    -- decidida: só mudam encerramento, sinalização de critério e revisão
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.motivo IS DISTINCT FROM OLD.motivo
       OR NEW.criterio IS DISTINCT FROM OLD.criterio
       OR NEW.origem IS DISTINCT FROM OLD.origem
       OR NEW.decidido_por IS DISTINCT FROM OLD.decidido_por
       OR NEW.decidido_em IS DISTINCT FROM OLD.decidido_em
       OR NEW.decisao_justificativa IS DISTINCT FROM OLD.decisao_justificativa
       OR NEW.criado_em IS DISTINCT FROM OLD.criado_em
       OR NEW.criado_por IS DISTINCT FROM OLD.criado_por THEN
      RAISE EXCEPTION 'pedido_ja_decidido' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.ativa = false AND NEW.ativa = true THEN
      RAISE EXCEPTION 'suspensao_encerrada_nao_reabre' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.tipo = 'suspensao' AND OLD.status = 'pendente' AND NEW.status = 'pendente'
     AND NEW.ativa = true THEN
    RAISE EXCEPTION 'pendente_nao_pode_ser_ativo' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_decisoes_imutaveis ON public.membro_decisoes_presenca;
CREATE TRIGGER trg_decisoes_imutaveis
  BEFORE UPDATE ON public.membro_decisoes_presenca
  FOR EACH ROW EXECUTE FUNCTION public._trg_decisoes_imutaveis();

-- ══════════════════════════════════════════════════════════════
-- 12. Auditoria (histórico completo de criação, decisão e retirada)
-- ══════════════════════════════════════════════════════════════

DROP TRIGGER IF EXISTS audit_membro_decisoes_presenca ON public.membro_decisoes_presenca;
CREATE TRIGGER audit_membro_decisoes_presenca
  AFTER INSERT OR UPDATE OR DELETE ON public.membro_decisoes_presenca
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_trigger();

NOTIFY pgrst, 'reload schema';
