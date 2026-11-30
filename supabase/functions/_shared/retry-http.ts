// Repetição com espera para chamadas HTTP que podem receber limite de taxa (429)
// ou erro temporário (5xx). Usada pelo send-email: o Resend aceita 10 requisições
// por segundo, e um disparo em massa (ex.: consulta para 82 membros) estoura isso.
// Testes: bun test supabase/functions/_shared/retry-http.test.ts

export const MAX_TENTATIVAS_HTTP = 5;

/** Espera (ms) antes da próxima tentativa: respeita Retry-After; senão backoff com jitter. */
export function esperaMs(tentativa: number, retryAfter: string | null, aleatorio: () => number = Math.random): number {
  const seg = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seg) && seg >= 0) return Math.min(seg, 10) * 1000 + Math.floor(aleatorio() * 250);
  const base = 400 * 2 ** (tentativa - 1); // 400, 800, 1600, 3200
  return Math.min(base, 5000) + Math.floor(aleatorio() * 400);
}

export function deveRepetir(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Chama `fazer` até obter resposta que não precise repetição (ou esgotar as tentativas). */
export async function comRetry(
  fazer: () => Promise<Response>,
  opts: { dormir?: (ms: number) => Promise<void>; max?: number; aleatorio?: () => number } = {},
): Promise<Response> {
  const dormir = opts.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const max = opts.max ?? MAX_TENTATIVAS_HTTP;
  let res!: Response;
  for (let t = 1; t <= max; t++) {
    try {
      res = await fazer();
    } catch (err) {
      if (t >= max) throw err;
      await dormir(esperaMs(t, null, opts.aleatorio));
      continue;
    }
    if (!deveRepetir(res.status) || t >= max) return res;
    await dormir(esperaMs(t, res.headers.get("retry-after"), opts.aleatorio));
  }
  return res;
}
