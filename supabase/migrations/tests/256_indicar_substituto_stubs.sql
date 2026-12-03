-- Stubs mínimos do schema do Supabase para testar a migration 256 localmente (NÃO usar em produção).
--   createdb t256
--   psql -q -v ON_ERROR_STOP=1 -d t256 -f tests/256_indicar_substituto_stubs.sql
--   psql -q -v ON_ERROR_STOP=1 -d t256 -f 256_recusa_prazo_indicar_substituto.sql
--   psql -q -t -A -v ON_ERROR_STOP=1 -d t256 -f tests/256_indicar_substituto_tests.sql
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'u-' || current_setting('test.uid', true) || '@teste' $$;
CREATE TABLE paroquias (id uuid PRIMARY KEY, nome text);
CREATE TABLE paroquia_config_escalas (paroquia_id uuid PRIMARY KEY, substituicao_horas_antes int);
CREATE TABLE membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid REFERENCES paroquias, nome text,
  auth_user_id uuid, email text, ativo bool DEFAULT true, tipo_acesso text DEFAULT 'membro');
CREATE TABLE profiles (id uuid PRIMARY KEY, paroquia_id uuid);
CREATE TABLE user_roles (user_id uuid, paroquia_id uuid, role text);
CREATE TABLE coordenadores (membro_id uuid, paroquia_id uuid, ativo bool DEFAULT true);
CREATE TABLE ministerios (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, nome text, cor text, categoria text);
CREATE TABLE membro_ministerios (membro_id uuid, ministerio_id uuid);
CREATE TABLE escalas (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid, titulo text, data date, hora_inicio time,
  hora_fim time, local text, solene bool DEFAULT false, tem_adoracao bool DEFAULT false, observacoes text, status text DEFAULT 'publicada');
CREATE TABLE escala_membros (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), escala_id uuid REFERENCES escalas, membro_id uuid REFERENCES membros,
  ministerio_id uuid REFERENCES ministerios, status text DEFAULT 'pendente', justificativa text, recusado_em timestamptz,
  ativo bool DEFAULT true, removido_em timestamptz, origem text, updated_at timestamptz,
  UNIQUE (escala_id, membro_id, ministerio_id));
CREATE TABLE indisponibilidades (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), membro_id uuid, data date, cancelada bool NOT NULL DEFAULT false);
CREATE TABLE substituicoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, escala_id uuid, escala_membro_id uuid NOT NULL REFERENCES escala_membros,
  solicitante_id uuid NOT NULL, substituto_id uuid, substituto_sugerido_id uuid,
  status text NOT NULL DEFAULT 'solicitada' CHECK (status IN ('solicitada','com_voluntario','aprovada','rejeitada','cancelada')),
  motivo_solicitacao text, motivo_rejeicao text, aprovado_por uuid, aprovado_em timestamptz, aberta_para_membros bool,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX substituicoes_escala_membro_ativa_uq ON substituicoes(escala_membro_id) WHERE status NOT IN ('cancelada','rejeitada');
CREATE TABLE historico_substituicoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), substituicao_id uuid REFERENCES substituicoes,
  acao text NOT NULL, actor_id uuid, detalhes jsonb NOT NULL DEFAULT '{}', created_at timestamptz DEFAULT now());
CREATE TABLE notificacoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paroquia_id uuid NOT NULL, titulo text NOT NULL, mensagem text,
  tipo text NOT NULL DEFAULT 'aviso' CHECK (tipo IN ('aviso','alerta','urgente','sistema')), lida bool DEFAULT false,
  destinatario_id uuid REFERENCES membros, link_referencia text, apenas_admin bool DEFAULT false, apenas_coordenacao bool DEFAULT false,
  created_at timestamptz DEFAULT now());
CREATE FUNCTION is_coordenador_da_paroquia(p uuid) RETURNS bool LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM membros WHERE auth_user_id = auth.uid() AND paroquia_id = p AND tipo_acesso = 'coordenador') $$;
CREATE FUNCTION _portal_is_admin(p uuid) RETURNS bool LANGUAGE sql STABLE AS $$ SELECT false $$;
-- coord_aprovar_substituicao copiada da migration 116 (versão em produção) para testar a aprovação:
CREATE OR REPLACE FUNCTION public.coord_aprovar_substituicao(p_substituicao_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_auth_id   UUID := auth.uid();
  v_coord_id  UUID;
  v_coord_par UUID;
  v_subst     public.substituicoes%ROWTYPE;
  v_em        public.escala_membros%ROWTYPE;
BEGIN
  IF v_auth_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  SELECT id, paroquia_id INTO v_coord_id, v_coord_par
  FROM public.membros
  WHERE (auth_user_id = v_auth_id
         OR LOWER(TRIM(COALESCE(email,''))) = LOWER(TRIM(COALESCE(auth.email(),''))))
    AND ativo = true LIMIT 1;

  IF v_coord_par IS NULL THEN
    SELECT paroquia_id INTO v_coord_par
    FROM public.profiles WHERE id = v_auth_id;
  END IF;

  IF v_coord_par IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'paroquia_not_found');
  END IF;

  SELECT * INTO v_subst FROM public.substituicoes
  WHERE id = p_substituicao_id AND paroquia_id = v_coord_par;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'substituicao_not_found');
  END IF;

  IF NOT (
    public.is_coordenador_da_paroquia(v_subst.paroquia_id)
    OR public._portal_is_admin(v_subst.paroquia_id)
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_permissao');
  END IF;

  IF v_subst.status <> 'com_voluntario' THEN
    RETURN jsonb_build_object('success', false, 'error', 'substituicao_sem_voluntario', 'status', v_subst.status);
  END IF;

  IF v_subst.substituto_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'sem_substituto');
  END IF;

  SELECT * INTO v_em FROM public.escala_membros WHERE id = v_subst.escala_membro_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'escala_membro_not_found');
  END IF;

  -- Soft-delete da linha do solicitante
  UPDATE public.escala_membros
     SET ativo = false, removido_em = now()
   WHERE id = v_subst.escala_membro_id;

  -- Upsert do substituto — origem='manual' (único valor válido além de motor/importado)
  INSERT INTO public.escala_membros
    (escala_id, membro_id, ministerio_id, status, ativo, removido_em, origem)
  VALUES
    (v_em.escala_id, v_subst.substituto_id, v_em.ministerio_id,
     'confirmado', true, NULL, 'manual')
  ON CONFLICT (escala_id, membro_id, ministerio_id) DO UPDATE
    SET status      = 'confirmado',
        ativo       = true,
        removido_em = NULL,
        origem      = 'manual';

  UPDATE public.substituicoes
     SET status = 'aprovada', aprovado_por = v_coord_id, aprovado_em = now()
   WHERE id = p_substituicao_id;

  INSERT INTO public.historico_substituicoes (substituicao_id, acao, actor_id, detalhes)
  VALUES (p_substituicao_id, 'aprovada', v_coord_id,
    jsonb_build_object(
      'membro_original', v_em.membro_id,
      'substituto',      v_subst.substituto_id,
      'escala_membro_id', v_subst.escala_membro_id
    ));

  RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.coord_aprovar_substituicao(UUID) TO authenticated;
