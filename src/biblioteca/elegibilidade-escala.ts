// ═══════════════════════════════════════════════════════════════════════════════
// Regra central de elegibilidade — restrições OBRIGATÓRIAS de escalação.
//
// Única fonte da verdade usada pelo motor (alocarMembros), pela ordenação por
// escassez, pela cobertura mínima e pela validação final do plano. Nenhuma etapa
// da geração pode atribuir um membro que esta função considere inelegível.
//
// Preferências (intervalo mínimo de dias, limite semanal/mensal, gênero,
// restrição de dia da semana) NÃO estão aqui: continuam sendo tratadas pelo motor
// como prioridade/último recurso, com alerta.
// ═══════════════════════════════════════════════════════════════════════════════

export type MotivoInelegivel =
  | "sem_vinculo"        // não tem vínculo com a função
  | "funcao_nao_pode"    // restrição "não pode" nesta função
  | "atuacao"            // não tem a atuação exigida pela função
  | "indisponivel"       // indisponibilidade cadastrada para a data
  | "nao_pode_missa"     // marcou "não posso" nesta missa (membro_missa_restricoes)
  | "suspenso"           // suspenso pela regra de presença (FASE 6C) — nunca escalado
  | "sem_formacao"       // Missa Solene: não teve presença confirmada na última formação
  | "ja_na_celebracao"   // já ocupa outra função nesta celebração
  | "mesmo_dia"          // já escalado em outra celebração do mesmo dia
  | "dia_adjacente"      // serviu no dia anterior (ou está escalado no dia seguinte)
  | "incompativel";      // incompatível com alguém já escalado nesta celebração

export const MOTIVO_INELEGIVEL_LABEL: Record<MotivoInelegivel, string> = {
  sem_vinculo:      "sem vínculo com a função",
  funcao_nao_pode:  "proibidos nesta função",
  atuacao:          "sem a atuação exigida",
  indisponivel:     "indisponíveis na data",
  nao_pode_missa:   "marcaram \"não posso\" nesta missa",
  suspenso:         "suspensos",
  sem_formacao:     "sem presença na última formação (Missa Solene)",
  ja_na_celebracao: "já escalados nesta celebração",
  mesmo_dia:        "já escalados em outra celebração do dia",
  dia_adjacente:    "serviram no dia anterior ou servem no seguinte",
  incompativel:     "incompatíveis com alguém já escalado",
};

export type MembroElegibilidade = {
  id: string;
  ministerio_ids: string[];
  funcoes_nao_pode_ids?: string[];
  atuacao_ids?: string[];
  suspenso?: boolean;
};

export type FuncaoElegibilidade = {
  ministerio_id: string;
  atuacoes_exigidas?: string[] | null;
};

export type IndisponibilidadeElegibilidade = {
  membro_id: string;
  data: string;
  tipo?: string | null;
  data_fim?: string | null;
  cancelada?: boolean | null;
};

export type ContextoElegibilidade = {
  /** Data da celebração (YYYY-MM-DD). */
  data: string;
  /** Indisponibilidades de data (dia, período, intervalo). */
  indisponibilidades: IndisponibilidadeElegibilidade[];
  /** Membros que marcaram "não posso" nesta missa. */
  naoPodeMissa?: ReadonlySet<string>;
  /** Membros já escalados em OUTRA celebração do mesmo dia (histórico + plano). */
  ocupadosNoDia?: ReadonlySet<string>;
  /** Membros escalados no dia anterior ou seguinte (só quando a paróquia impede repetição consecutiva). */
  diasAdjacentes?: ReadonlySet<string>;
  /** Membros já alocados nesta celebração. */
  jaNaCelebracao?: ReadonlySet<string>;
  /** Pares incompatíveis: membro → membros com quem não pode servir junto. */
  incompat?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Escala individual com "ignorar indisponibilidades" ligado pela coordenação. */
  ignorarIndisponibilidades?: boolean;
  /** Função aceita o mesmo membro em mais de uma função desta celebração. */
  duplicidadePermitida?: boolean;
  /**
   * Missa Solene: só podem ser escalados os membros com presença confirmada pela
   * coordenação na última formação. Preencher SOMENTE quando a celebração é solene;
   * undefined = regra não se aplica.
   */
  aptosSolene?: ReadonlySet<string>;
};

/**
 * Indisponibilidade de data. Mesma semântica que o motor sempre usou:
 * "intervalo" cobre data..data_fim; qualquer outro tipo (dia, período) bloqueia o dia inteiro.
 */
export function estaIndisponivelNaData(
  membro_id: string,
  data: string,
  indisponibilidades: readonly IndisponibilidadeElegibilidade[],
): boolean {
  return indisponibilidades.some((i) => {
    if (i.membro_id !== membro_id || i.cancelada) return false;
    const ini = i.data.slice(0, 10);
    if (i.tipo === "intervalo" && i.data_fim) return data >= ini && data <= i.data_fim.slice(0, 10);
    return ini === data;
  });
}

/**
 * Avalia as restrições obrigatórias. Retorna null quando o membro é elegível,
 * ou o primeiro motivo de exclusão encontrado.
 */
export function avaliarElegibilidade(
  membro: MembroElegibilidade,
  funcao: FuncaoElegibilidade,
  ctx: ContextoElegibilidade,
): MotivoInelegivel | null {
  if (!membro.ministerio_ids.includes(funcao.ministerio_id)) return "sem_vinculo";
  if (membro.funcoes_nao_pode_ids?.includes(funcao.ministerio_id)) return "funcao_nao_pode";
  if (funcao.atuacoes_exigidas?.length) {
    const at = membro.atuacao_ids ?? [];
    if (!funcao.atuacoes_exigidas.some((a) => at.includes(a))) return "atuacao";
  }
  if (membro.suspenso) return "suspenso";
  if (ctx.aptosSolene && !ctx.aptosSolene.has(membro.id)) return "sem_formacao";
  if (!ctx.ignorarIndisponibilidades) {
    if (estaIndisponivelNaData(membro.id, ctx.data, ctx.indisponibilidades)) return "indisponivel";
    if (ctx.naoPodeMissa?.has(membro.id)) return "nao_pode_missa";
  }
  if (ctx.ocupadosNoDia?.has(membro.id)) return "mesmo_dia";
  if (ctx.diasAdjacentes?.has(membro.id)) return "dia_adjacente";
  if (!ctx.duplicidadePermitida && ctx.jaNaCelebracao?.has(membro.id)) return "ja_na_celebracao";
  const inc = ctx.incompat?.get(membro.id);
  if (inc && ctx.jaNaCelebracao && [...ctx.jaNaCelebracao].some((id) => inc.has(id))) return "incompativel";
  return null;
}

/** Monta o mapa de incompatibilidades a partir dos pares de membro_incompatibilidades. */
export function montarMapaIncompat(
  pares: readonly { membro_a_id: string; membro_b_id: string }[],
): Map<string, Set<string>> {
  const mapa = new Map<string, Set<string>>();
  for (const p of pares) {
    if (!mapa.has(p.membro_a_id)) mapa.set(p.membro_a_id, new Set());
    if (!mapa.has(p.membro_b_id)) mapa.set(p.membro_b_id, new Set());
    mapa.get(p.membro_a_id)!.add(p.membro_b_id);
    mapa.get(p.membro_b_id)!.add(p.membro_a_id);
  }
  return mapa;
}

/** Texto explicando por que uma vaga ficou vazia, a partir das contagens de exclusão. */
export function descreverExclusoes(contagem: Partial<Record<MotivoInelegivel, number>>): string {
  const partes = (Object.keys(MOTIVO_INELEGIVEL_LABEL) as MotivoInelegivel[])
    .filter((k) => k !== "sem_vinculo" && (contagem[k] ?? 0) > 0)
    .map((k) => `${contagem[k]} ${MOTIVO_INELEGIVEL_LABEL[k]}`);
  return partes.join(", ");
}
