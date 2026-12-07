// ═══════════════════════════════════════════════════════════════════════════════
// Carregamento paginado de consultas Supabase (PostgREST).
//
// O Supabase devolve no máximo "Max rows" linhas por pedido (1000 em produção),
// sem erro e sem aviso. Este carregador busca TODAS as páginas com .range():
//   • avança pelo número de linhas que realmente vieram (funciona com qualquer
//     Max rows, inclusive menor que o tamanho de página pedido);
//   • para quando uma página vem vazia;
//   • exige ordenação estável por coluna única (o chamador inclui .order("id"))
//     para nenhuma linha pular ou repetir entre páginas;
//   • remove duplicadas pela chave, como proteção extra;
//   • lança erro em qualquer página — nunca devolve lista parcial em silêncio.
// ═══════════════════════════════════════════════════════════════════════════════

export const TAMANHO_PAGINA_PADRAO = 1000;
const MAX_PAGINAS = 500;

type RespostaSupabase<T> = { data: T[] | null; error: { message: string } | null };

/** Builder de consulta com .range() — o retorno de supabase.from(...).select(...) ou .rpc(...). */
export type ConsultaPaginavel<T> = {
  range: (inicio: number, fim: number) => PromiseLike<RespostaSupabase<T>>;
};

export type OpcoesPaginacao<T> = {
  /** Linhas pedidas por página (padrão 1000). */
  tamanhoPagina?: number;
  /** Chave única para remover duplicadas. Padrão: coluna `id`, quando existir. */
  chave?: (linha: T) => string;
  /** Nome da consulta, para a mensagem de erro. */
  contexto?: string;
};

/**
 * Busca todas as páginas de uma consulta.
 * @param montarConsulta função que devolve um builder NOVO a cada chamada, já com
 *        select, filtros e ordenação estável (ex.: `.order("id")`).
 */
export async function buscarTodasPaginas<T>(
  montarConsulta: () => ConsultaPaginavel<T>,
  opcoes: OpcoesPaginacao<T> = {},
): Promise<T[]> {
  const tamanho = Math.max(1, opcoes.tamanhoPagina ?? TAMANHO_PAGINA_PADRAO);
  const chave = opcoes.chave ?? ((l: T) => {
    const id = (l as { id?: unknown })?.id;
    return id == null ? "" : String(id);
  });
  const vistos = new Set<string>();
  const todas: T[] = [];
  let inicio = 0;

  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const { data, error } = await montarConsulta().range(inicio, inicio + tamanho - 1);
    if (error) {
      throw new Error(`${opcoes.contexto ?? "Consulta"}: falha ao carregar a página ${pagina + 1} — ${error.message}`);
    }
    const linhas = data ?? [];
    if (linhas.length === 0) return todas;
    for (const l of linhas) {
      const k = chave(l);
      if (k) {
        if (vistos.has(k)) continue;
        vistos.add(k);
      }
      todas.push(l);
    }
    inicio += linhas.length;
  }
  throw new Error(`${opcoes.contexto ?? "Consulta"}: mais de ${MAX_PAGINAS} páginas — carregamento interrompido.`);
}
