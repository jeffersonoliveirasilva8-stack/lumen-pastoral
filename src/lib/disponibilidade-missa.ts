/**
 * Disponibilidade declarada pelo membro para missas "opt-in"
 * (missas_padrao.exige_disponibilidade = true — ex.: missa das 6h).
 *
 * Regra: numa missa opt-in só pode ser escalado quem tem uma resposta em
 * membro_disponibilidades_missa válida para a data da celebração.
 *   • vigencia "sem_fim": vale a partir de data_inicio, sem término.
 *   • vigencia "ferias":  vale só entre data_inicio e data_fim (inclusive).
 *
 * O motor de escalas recebe isso como indisponibilidades sintéticas (mesmo
 * mecanismo de membro_missa_restricoes), então nada no motor muda.
 */

export type VigenciaDisponibilidade = "ferias" | "sem_fim";

export type DisponibilidadeMissa = {
  membro_id: string;
  missa_padrao_id: string;
  vigencia: VigenciaDisponibilidade;
  data_inicio: string; // YYYY-MM-DD
  data_fim: string | null; // YYYY-MM-DD (só em "ferias")
  observacao?: string | null;
};

export type MissaOptIn = {
  id: string;
  dia_semana: number;
  hora_inicio: string | null;
  exige_disponibilidade?: boolean | null;
  recorrencia?: { tipo?: string } | null;
};

export const DIA_SEMANA_LONGO = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

/** A resposta vale para a data (YYYY-MM-DD)? */
export function disponibilidadeValidaEm(
  d: Pick<DisponibilidadeMissa, "vigencia" | "data_inicio" | "data_fim">,
  data: string,
): boolean {
  if (data < d.data_inicio) return false;
  if (d.vigencia === "ferias") return !!d.data_fim && data <= d.data_fim;
  return true;
}

/** Já passou do fim das férias (resposta não vale mais para nenhuma data futura)? */
export function disponibilidadeExpirada(
  d: Pick<DisponibilidadeMissa, "vigencia" | "data_fim">,
  hoje: string,
): boolean {
  return d.vigencia === "ferias" && !!d.data_fim && d.data_fim < hoje;
}

/** Índice missa_padrao_id → respostas. */
export function indexarDisponibilidades(
  disps: DisponibilidadeMissa[],
): Record<string, DisponibilidadeMissa[]> {
  const map: Record<string, DisponibilidadeMissa[]> = {};
  for (const d of disps) (map[d.missa_padrao_id] ??= []).push(d);
  return map;
}

/**
 * Missas opt-in que correspondem a uma celebração: a missa padrão de origem,
 * se conhecida; senão, as missas opt-in do mesmo dia da semana e horário.
 */
export function missasOptInDaCelebracao(
  missasPadrao: MissaOptIn[],
  data: string,
  horaInicio: string | null | undefined,
  missaPadraoId?: string | null,
): MissaOptIn[] {
  if (missaPadraoId) {
    const mp = missasPadrao.find((m) => m.id === missaPadraoId);
    if (mp) return mp.exige_disponibilidade ? [mp] : [];
  }
  const dia = new Date(data + "T12:00:00").getDay();
  const hora = (horaInicio ?? "").slice(0, 5);
  if (!hora) return []; // sem horário não dá para afirmar que é a missa opt-in
  return missasPadrao.filter(
    (mp) =>
      mp.exige_disponibilidade &&
      mp.recorrencia?.tipo !== "esporadico" &&
      mp.dia_semana === dia &&
      (mp.hora_inicio ?? "").slice(0, 5) === hora,
  );
}

/**
 * Bloqueios (formato de indisponibilidade de dia inteiro) para quem NÃO
 * declarou disponibilidade válida numa celebração de missa opt-in.
 * Retorna [] quando a celebração não é de missa opt-in.
 */
export function bloqueiosPorDisponibilidade(
  missasOptIn: MissaOptIn[],
  data: string,
  membroIds: string[],
  dispPorMissa: Record<string, DisponibilidadeMissa[]>,
): { membro_id: string; data: string }[] {
  if (missasOptIn.length === 0) return [];
  const liberados = new Set<string>();
  for (const mp of missasOptIn) {
    for (const d of dispPorMissa[mp.id] ?? []) {
      if (disponibilidadeValidaEm(d, data)) liberados.add(d.membro_id);
    }
  }
  return membroIds
    .filter((id) => !liberados.has(id))
    .map((membro_id) => ({ membro_id, data }));
}

/**
 * Atalho para os pontos de geração/sugestão de escala: identifica se a
 * celebração é de missa opt-in e devolve os bloqueios de quem não declarou.
 */
export function bloqueiosOptInCelebracao(
  missasPadrao: MissaOptIn[],
  data: string,
  horaInicio: string | null | undefined,
  membroIds: string[],
  dispPorMissa: Record<string, DisponibilidadeMissa[]>,
  missaPadraoId?: string | null,
): { membro_id: string; data: string }[] {
  return bloqueiosPorDisponibilidade(
    missasOptInDaCelebracao(missasPadrao, data, horaInicio, missaPadraoId),
    data,
    membroIds,
    dispPorMissa,
  );
}
