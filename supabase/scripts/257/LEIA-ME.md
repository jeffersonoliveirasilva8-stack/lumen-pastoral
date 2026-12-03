# Aplicar a migration 257 em produção

Rodar na raiz do projeto, nesta ordem:

1. `supabase db query --linked -f supabase/scripts/257/0_leitura.sql`: só leitura. `eh_a_254` precisa ser `true`.
2. `supabase db query --linked -f supabase/scripts/257/1_ensaio_257_rollback.sql`: aplica dentro de uma transação, roda os 8 testes e desfaz tudo. O resultado esperado é o erro `ENSAIO_OK_ROLLBACK`.
3. `supabase db query --linked -f supabase/scripts/257/2_aplicar_257.sql`: aplica de verdade. Se a RPC em produção não for a da 254, aborta sem alterar nada (`ABORTADO_SEM_ALTERAR`). Rodar duas vezes também aborta na segunda.

Depois de aplicar, mescle o PR para publicar o frontend.
