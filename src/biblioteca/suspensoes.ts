/**
 * Fluxo de aprovação de suspensões por ausência (migration 258).
 * Funções puras: classificação das linhas em abas e tradução dos erros das RPCs.
 */

export type SuspensaoLinha = {
  id: string;
  membro_id: string;
  membro_nome: string;
  funcoes: string[] | null;
  status: "pendente" | "aprovada" | "rejeitada";
  ativa: boolean;
  origem: "automatica" | "manual" | "legado_automatica";
  motivo: string | null;
  criterio: Record<string, unknown> | null;
  criterio_atual: Record<string, unknown> | null;
  criterio_atendido: boolean | null;
  identificada_em: string;
  reavaliado_em: string | null;
  decidido_por_nome: string | null;
  decidido_em: string | null;
  decisao_justificativa: string | null;
  encerrada_em: string | null;
  encerrada_por_nome: string | null;
  encerrada_motivo: string | null;
  imune_ate: string | null;
  revisada_em: string | null;
  revisada_por_nome: string | null;
  revisao_justificativa: string | null;
};

export type AbaSuspensao =
  "pendentes" | "aprovadas" | "rejeitadas" | "reavaliacao";

/** Suspensão vigente (efetiva): aprovada e ainda ativa. */
export const ehVigente = (s: SuspensaoLinha) =>
  s.status === "aprovada" && s.ativa;

/**
 * Precisa de reavaliação: suspensão vigente automática/legada que (a) é legado sem
 * aprovação registrada ou (b) deixou de atender o critério, e ainda não foi revisada
 * depois da última sinalização.
 */
export function precisaReavaliacao(s: SuspensaoLinha): boolean {
  if (!ehVigente(s) || s.origem === "manual") return false;
  const legadoSemAprovacao = s.origem === "legado_automatica" && !s.decidido_em;
  const naoAtende = s.criterio_atendido === false;
  if (!legadoSemAprovacao && !naoAtende) return false;
  if (!s.revisada_em) return true;
  // revisada: só volta à lista se foi sinalizada de novo depois da revisão
  return (
    naoAtende &&
    !!s.reavaliado_em &&
    new Date(s.reavaliado_em) > new Date(s.revisada_em)
  );
}

export function abaDe(s: SuspensaoLinha): AbaSuspensao | null {
  if (s.status === "pendente") return "pendentes";
  if (s.status === "rejeitada") return "rejeitadas";
  if (precisaReavaliacao(s)) return "reavaliacao";
  return "aprovadas";
}

export function agrupar(
  linhas: SuspensaoLinha[],
): Record<AbaSuspensao, SuspensaoLinha[]> {
  const out: Record<AbaSuspensao, SuspensaoLinha[]> = {
    pendentes: [],
    aprovadas: [],
    rejeitadas: [],
    reavaliacao: [],
  };
  for (const l of linhas) {
    const a = abaDe(l);
    if (a) out[a].push(l);
  }
  return out;
}

export const JUSTIFICATIVA_MIN = 5;
export const justificativaValida = (t: string) =>
  t.trim().length >= JUSTIFICATIVA_MIN;

const ERROS: Record<string, string> = {
  not_authenticated: "Sessão expirada. Entre novamente.",
  sem_permissao: "Você não tem permissão para decidir sobre este membro.",
  pedido_nao_encontrado: "Pedido não encontrado.",
  pedido_ja_decidido:
    "Este pedido já foi decidido por outra pessoa. Atualize a lista.",
  justificativa_obrigatoria: `Informe uma justificativa (mínimo ${JUSTIFICATIVA_MIN} caracteres).`,
  membro_ja_suspenso: "Este membro já está suspenso.",
  membro_nao_suspenso: "Este membro não está suspenso.",
  suspensao_nao_vigente: "Esta suspensão não está mais vigente.",
  decisao_invalida: "Decisão inválida.",
  membro_nao_encontrado: "Membro não encontrado.",
};

export const mensagemErroSuspensao = (codigo: string) =>
  ERROS[codigo] ?? `Erro: ${codigo}`;

/** Texto curto do critério (usa o snapshot do pedido, ou o atual se for o caso). */
export function resumoCriterio(
  c: Record<string, unknown> | null | undefined,
): string | null {
  if (!c) return null;
  const conv = Number(c.convocacoes),
    aus = Number(c.ausencias),
    taxa = Number(c.taxa_ausencia);
  if (!Number.isFinite(conv) || !Number.isFinite(aus)) return null;
  const pct = Number.isFinite(taxa) ? ` (${Math.round(taxa * 100)}%)` : "";
  return `${aus} ausências em ${conv} convocações${pct} — janela de ${c.janela_dias ?? 45} dias`;
}

export type EventoSuspensao = {
  id: string;
  decisao_id: string;
  evento:
    "criada" | "aprovada" | "rejeitada" | "mantida" | "reavaliada" | "retirada";
  ator_nome: string | null;
  ator_papel: string;
  justificativa: string | null;
  detalhes: Record<string, unknown>;
  criado_em: string;
};

const ROTULO_EVENTO: Record<EventoSuspensao["evento"], string> = {
  criada: "Pedido criado",
  aprovada: "Suspensão aprovada",
  rejeitada: "Pedido rejeitado",
  mantida: "Suspensão mantida após revisão",
  reavaliada: "Critério reavaliado",
  retirada: "Suspensão retirada",
};

export function rotuloEvento(e: EventoSuspensao): string {
  if (e.evento === "reavaliada") {
    return e.detalhes?.criterio_atendido === false
      ? "Reavaliação: não atende mais o critério"
      : "Reavaliação: atende o critério";
  }
  return ROTULO_EVENTO[e.evento] ?? e.evento;
}
