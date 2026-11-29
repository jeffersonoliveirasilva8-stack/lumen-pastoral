-- Migration 250 — Guia de boas-vindas do Portal do Servidor: lembrar por membro
--
-- Problema: o popup "Bem-vindo ao Portal do Servidor!" só era lembrado no
-- localStorage do navegador. Quem abre o portal pelo link do WhatsApp (navegador
-- interno, que costuma descartar o armazenamento), troca de aparelho/navegador ou
-- limpa os dados via o guia de novo a cada acesso, mesmo já cadastrado.
--
-- Correção: a informação passa a ficar no banco, no próprio membro.
--   • membros.boas_vindas_vistas_em — quando o membro fechou/pulou/concluiu o guia;
--   • portal_marcar_boas_vindas_vistas() — o membro logado marca o próprio registro
--     (SECURITY DEFINER, só toca a linha com auth_user_id = auth.uid(); não abre
--     UPDATE genérico em membros);
--   • backfill: quem já tem conta vinculada e cadastro completo é considerado como
--     já tendo visto o guia, para parar de aparecer imediatamente.
--
-- O front continua usando o localStorage como cache rápido e tolera esta migration
-- ainda não aplicada (cai no comportamento antigo). Idempotente.

ALTER TABLE public.membros
  ADD COLUMN IF NOT EXISTS boas_vindas_vistas_em TIMESTAMPTZ;

COMMENT ON COLUMN public.membros.boas_vindas_vistas_em IS
  'Quando o membro dispensou o guia de boas-vindas do Portal do Servidor. NULL = ainda não viu.';

UPDATE public.membros
   SET boas_vindas_vistas_em = now()
 WHERE boas_vindas_vistas_em IS NULL
   AND auth_user_id IS NOT NULL
   AND perfil_completo = true;

CREATE OR REPLACE FUNCTION public.portal_marcar_boas_vindas_vistas()
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.membros
     SET boas_vindas_vistas_em = now()
   WHERE auth_user_id = auth.uid()
     AND boas_vindas_vistas_em IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.portal_marcar_boas_vindas_vistas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.portal_marcar_boas_vindas_vistas() TO authenticated;
