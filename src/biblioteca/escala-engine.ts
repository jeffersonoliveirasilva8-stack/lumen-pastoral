// ═══════════════════════════════════════════════════════════════════════════════
// Motor de Escalas V3 — Lumen Pastoral
// Algoritmo configurável, sem hardcodes de função/paróquia.
// Dois modos de scoring: equidade (escalas comuns) e mérito+rodízio (solenidades/funções principais).
// ═══════════════════════════════════════════════════════════════════════════════

import {
  avaliarElegibilidade,
  descreverExclusoes,
  estaIndisponivelNaData,
  type MotivoInelegivel,
} from "./elegibilidade-escala";

// ── Tipos públicos ────────────────────────────────────────────────────────────

export type MembroEngine = {
  id: string;
  nome: string;
  score: number;
  ativo: boolean;
  /** @deprecated use preferenciaisSolene param em alocarMembros. Mantido para compatibilidade. */
  forcar_escalacao_solene?: boolean;
  ministerio_ids: string[];
  funcoes_nao_pode_ids?: string[];
  restricoes_dia_semana?: number[];
  atuacao_ids?: string[];
  sexo?: "M" | "F" | null;
  prioridade_escala?: string;
  /** Taxa de presença nas convocações (0–1). Usada no scoring de solenidades. */
  taxa_presenca?: number;
  /** Número de formações/compromissos pastorais com presença confirmada nos últimos 6 meses. */
  formacao_participacoes?: number;
  /** Suspenso pela regra de presença (FASE 6C): nunca é escalado pelo motor. */
  suspenso?: boolean;
};

export type IndisponibilidadeEngine = {
  membro_id: string;
  data: string;
  tipo?: string | null;
  hora_inicio?: string | null;
  hora_fim?: string | null;
  data_fim?: string | null;
  cancelada?: boolean | null;
};

export type FuncaoNecessaria = {
  ministerio_id: string;
  ministerio_nome: string;
  quantidade: number;
  atuacoes_exigidas?: string[];
  /** normal = equilíbrio primeiro; principal = experiência+rodízio em solenidades */
  relevancia?: "normal" | "principal";
  /** quando true, membro já alocado pode ser usado como fallback de último recurso */
  duplicidade_permitida?: boolean;
  /** menor = processado antes (funções mais importantes primeiro) */
  ordem_prioridade?: number;
};

export type ContextoEscala = {
  data: string;
  tipo: string;
  solene: boolean;
  tem_adoracao: boolean;
  tem_bispo: boolean;
  paramentacao_obrigatoria?: boolean;
  /** Data de corte para rodízio de solenidades (YYYY-MM-DD). Solenidades anteriores a esta data são ignoradas. */
  data_corte_rodizio?: string;
};

export type ConfigParoquia = {
  usa_tochas?: boolean;
  usa_turibulo?: boolean;
  usa_naveta?: boolean;
  usa_baculifero?: boolean;
  usa_mitrifero?: boolean;
  limite_semanal?: number;
  limite_mensal?: number;
  impedir_repeticao_seguida?: boolean;
  intervalo_minimo_dias?: number;
  /** @deprecated ignorado no V3 — relevancia por função substitui este flag global */
  prioridade_score?: boolean;
  prioridade_bonus_alto?: number;
  prioridade_bonus_medio?: number;
  distribuicao_masc_pct?: number;
  variedade_ministerio?: boolean;
  /** pts extras para membro marcado como preferencial em solenidades (padrão: 20) */
  bonus_preferencial_solene?: number;
};

/** Vínculo membro–função que confere bônus em solenidades (substitui Regra Jefferson) */
export type PreferencialSolene = {
  ministerio_id: string;
  membro_id: string;
};

export type MinisterioBase = {
  id: string;
  nome: string;
  ativo: boolean;
};

export type MembroAlocado = {
  membro_id: string;
  membro_nome: string;
  ministerio_id: string;
  forcado: boolean;
  motivo: string;
};

export type DetalheFuncao = {
  ministerio_id: string;
  ministerio_nome: string;
  solicitados: number;
  alocados: number;
  motivo_vazio?: string;
};

// ── Tipos de insight (diagnóstico detalhado) ──────────────────────────────────

export type ScoreBreakdown = {
  // Campos modo COMUM (equidade)
  tempo_sem_servir: number;
  participacao_recente: number;
  frequencia_historica: number;
  ranking_bonus: number;
  aleatoriedade: number;
  // S2 — equidade proporcional (substituiu participacao_recente quando mapa disponível)
  s2_equidade?: number;        // 0–100; undefined = S2 não aplicado (fallback para participacao_recente)
  s2_oportunidades?: number;   // denominador usado no cálculo
  s2_recebidas?: number;       // numerador usado no cálculo
  // Campos modo SOLENE_PRINCIPAL (mérito + rodízio)
  rotacao_funcao: number;
  experiencia_funcao: number;
  score_merito: number;
  taxa_presenca_score: number;
  formacao_score: number;
  bonus_preferencial: number;
  // Comuns
  penalidade: number;
  prioridade_bonus: number;
  total: number;
  modo: "comum" | "solene_principal";
};

/** Resultado de get_oportunidades_por_membro para um único membro. */
export type OportunidadesMembro = {
  oportunidades: number;
  escalas_recebidas: number;
};

export type InsightCandidato = {
  membro_id: string;
  nome: string;
  score_final: number;
  dias_sem_servir: number;
  participacoes_30d: number;
  participacoes_total: number;
  breakdown: ScoreBreakdown;
  escolhido: boolean;
  motivo_exclusao?: string;
  taxa_presenca_pct?: number;          // 0–100
  formacao_participacoes?: number;
  serviu_solene_anterior?: boolean;
  ultima_solenidade?: string | null;    // data "yyyy-mm-dd" da última solenidade servida
};

export type InsightFuncao = {
  ministerio_id: string;
  ministerio_nome: string;
  solicitados: number;
  alocados: number;
  candidatos_avaliados: number;
  excluidos: {
    sem_vinculo: number;
    indisponibilidade: number;
    dia_semana: number;
    funcao_nao_pode: number;
    atuacao: number;
    ja_alocado: number;
    acima_limite: number;
    solenidade_recente: number; // de-priorizado (serviu na última solenidade)
    intervalo_minimo: number;   // serviu dentro do intervalo_minimo_dias (pool5, soft)
    suspenso?: number;          // suspenso pela regra de presença (nunca escalado)
    mesmo_dia?: number;         // já escalado em outra celebração do mesmo dia
    dia_adjacente?: number;     // serviu no dia anterior / escalado no seguinte (repetição consecutiva)
    incompativel?: number;      // incompatível com alguém já escalado nesta celebração
  };
  top_candidatos: InsightCandidato[];
  escolhidos: InsightCandidato[];
  motivo_vazio?: string;
  ultima_data_solene?: string | null; // data da última solenidade para esta função
  /** Preenchido quando o membro escolhido serviu na semana anterior — repetição inevitável. */
  repeticao_inevitavel?: {
    membro_nome: string;
    penalidade: number;
    total_pool1: number;   // candidatos em pool1 (todos também penalizados)
    total_pool5: number;   // candidatos em pool5 (intervalo_minimo)
  };
};

export type ResultadoAlocacao = {
  alocacoes: MembroAlocado[];
  alertas: string[];
  detalhesPorFuncao: DetalheFuncao[];
  insights: InsightFuncao[];
};

export type HistoricoRecente = {
  membro_id: string;
  ministerio_id: string;
  data: string;
  /** 'solene' | 'bispo' preenchido pela trigger — permite rodízio exclusivo entre solenidades */
  tipo_evento?: string;
};

// ── Constantes ────────────────────────────────────────────────────────────────

// Com 65 acólitos e ~24 slots/semana, o ciclo esperado é ~2,7 semanas.
// Cap em 28 dias torna a fórmula sensível exatamente na janela 1–4 semanas
// em vez de diluir a diferença num range de 120 dias sem significado pastoral.
const CAP_DIAS_SEM_SERVIR   = 28;
const CAP_DIAS_ROTACAO_FUNC = 180;  // 6 meses = rodízio máximo para funções principais
const CAP_PARTICIPACOES_30D = 5;
const CAP_FORMACOES_6M      = 10;   // 10 formações em 6 meses = participação plena
// B7: janela máxima para frequenciaHistorica — evita que histórico ilimitado
// penalize permanentemente membros antigos. 365 dias = 1 ano de memória.
const CAP_HIST_JANELA_DIAS  = 365;

const PENALIDADE_MESMO_DIA    = 50;
const PENALIDADE_DIA_ANTERIOR = 30;
const PENALIDADE_DOIS_DIAS    = 15;
const PENALIDADE_MESMA_SEMANA    = 40; // 3–7 dias atrás (inclusive): evita repetição semanal
const PENALIDADE_PROGRESSIVA_MAX = 25; // dias 9–30: decaimento linear (mantém curva original)


// Termos litúrgicos universais para funções acessórias (não são específicos de nenhuma paróquia).
// Usados apenas em getFuncoesAdicionais — nunca para decisões de alocação.
const TERMOS_ACESSORIOS: Record<string, string[]> = {
  turibulo:   ["turíbulo", "turibulo", "incenso", "turifer", "turiferário"],
  naveta:     ["naveta", "naveteiro", "naviculário", "navicular"],
  tocha:      ["tocha", "torch", "archeiro"],
  baculifero: ["baculífero", "baculifero", "báculo", "baculo", "portador do báculo"],
  mitrifero:  ["mitrífero", "mitrifero", "mitra", "portador da mitra"],
};

// ── Utilitários ───────────────────────────────────────────────────────────────

function nomeContem(nome: string, termos: string[]): boolean {
  const lower = nome.toLowerCase();
  return termos.some((t) => lower.includes(t));
}

function dateDiffDays(a: string, b: string): number {
  return Math.round(
    (new Date(b + "T12:00:00").getTime() - new Date(a + "T12:00:00").getTime()) /
    86_400_000,
  );
}

function somarDias(data: string, dias: number): string {
  const d = new Date(data + "T12:00:00");
  d.setDate(d.getDate() + dias);
  return d.toISOString().slice(0, 10);
}

function estaIndisponivel(
  membro_id: string,
  data: string,
  indisponibilidades: IndisponibilidadeEngine[],
): boolean {
  return estaIndisponivelNaData(membro_id, data, indisponibilidades);
}

function ehDomingo(data: string): boolean {
  return new Date(data + "T12:00:00").getDay() === 0;
}

export function getDiaSemana(data: string): number {
  return new Date(data + "T12:00:00").getDay();
}

const TIPOS_SOLENES = new Set(["festa", "novena", "solenidade"]);

export function ehMissaSolene(tipo: string, solene: boolean, tem_bispo: boolean): boolean {
  return solene || tem_bispo || TIPOS_SOLENES.has((tipo ?? "").toLowerCase().trim());
}

export type NomeDiaSemana =
  | "Domingo" | "Segunda" | "Terça" | "Quarta"
  | "Quinta" | "Sexta" | "Sábado";

export const DIAS_SEMANA: NomeDiaSemana[] = [
  "Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado",
];

// ── isApto (utilitário para uso externo) ─────────────────────────────────────

export function isApto(
  membro: MembroEngine,
  ministerio_id: string,
  data: string,
  indisponibilidades: IndisponibilidadeEngine[],
  ja_alocados: Set<string>,
  atuacoes_exigidas?: string[],
): boolean {
  if (!membro.ativo) return false;
  if (membro.suspenso) return false;
  if (!membro.ministerio_ids.includes(ministerio_id)) return false;
  if (ja_alocados.has(membro.id)) return false;
  if (estaIndisponivel(membro.id, data, indisponibilidades)) return false;
  if (membro.restricoes_dia_semana?.length && membro.restricoes_dia_semana.includes(getDiaSemana(data))) return false;
  if (membro.funcoes_nao_pode_ids?.includes(ministerio_id)) return false;
  if (atuacoes_exigidas?.length) {
    const memAtuacoes = membro.atuacao_ids ?? [];
    if (!atuacoes_exigidas.some((a) => memAtuacoes.includes(a))) return false;
  }
  return true;
}

// ── Estatísticas do grupo ─────────────────────────────────────────────────────

type GrupoStats = {
  maxTotal: number;
  maxRecente: number;
  maxDbScore: number;
  maxPorFuncao: Record<string, number>; // ministerio_id → count máximo do grupo
  // Equidade de oportunidade: max(hist / nMinistérios) — normaliza pelo tamanho do "portfólio"
  // de cada membro, evitando que quem tem mais vínculos seja penalizado por ter mais exposição.
  maxRatioOportunidade: number;
};

function computeGrupoStats(
  membros: MembroEngine[],
  historico: HistoricoRecente[],
  data30dAtras: string,
  dataEvento: string,
  dataJanelaHist: string,
): GrupoStats {
  let maxTotal = 0, maxRecente = 0, maxDbScore = 0, maxRatioOportunidade = 0;
  const maxPorFuncao: Record<string, number> = {};

  for (const m of membros) {
    const hist       = historico.filter((h) => h.membro_id === m.id && h.data < dataEvento);
    // B7: historico para frequenciaHistorica usa janela de CAP_HIST_JANELA_DIAS para evitar
    // que membros antigos fiquem permanentemente penalizados por participações muito antigas.
    const histJanela = hist.filter((h) => h.data >= dataJanelaHist);
    maxTotal   = Math.max(maxTotal, hist.length);
    maxRecente = Math.max(maxRecente, hist.filter((h) => h.data >= data30dAtras).length);
    maxDbScore = Math.max(maxDbScore, m.score);
    // Ratio de oportunidade: convocações dentro da janela ÷ nº de ministérios vinculados.
    const nMin = Math.max(m.ministerio_ids.length, 1);
    maxRatioOportunidade = Math.max(maxRatioOportunidade, histJanela.length / nMin);

    // Máximo por função (para normalizar experiência em modo solene_principal)
    for (const h of histJanela) {
      maxPorFuncao[h.ministerio_id] = Math.max(maxPorFuncao[h.ministerio_id] ?? 0, 1);
    }
  }
  // Segunda passagem: calcular máximo real por função (dentro da janela)
  for (const m of membros) {
    const histJanela = historico.filter((h) => h.membro_id === m.id && h.data < dataEvento && h.data >= dataJanelaHist);
    for (const funcao_id of Object.keys(maxPorFuncao)) {
      const cnt = histJanela.filter((h) => h.ministerio_id === funcao_id).length;
      maxPorFuncao[funcao_id] = Math.max(maxPorFuncao[funcao_id] ?? 0, cnt);
    }
  }

  return { maxTotal, maxRecente, maxDbScore, maxPorFuncao, maxRatioOportunidade };
}

// ── simpleHash ────────────────────────────────────────────────────────────────
// Tiebreaker determinístico por data: garante que membros com score idêntico
// sejam ordenados diferentemente a cada data, quebrando padrões semanais fixos.
function simpleHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) & 0x7fffffff;
  return h;
}

// ── calcularScore ─────────────────────────────────────────────────────────────
// Dois modos:
//   COMUM         → equilíbrio de oportunidades (qualquer função em escala normal)
//   SOLENE_PRINCIPAL → mérito + rodízio (funções com relevancia="principal" em solenidades)

function calcularScore(
  membro: MembroEngine,
  funcao: FuncaoNecessaria,
  historico: HistoricoRecente[],
  dataEvento: string,
  data30dAtras: string,
  stats: GrupoStats,
  modoSolenePrincipal: boolean,
  ehPreferencialSolene: boolean,
  config?: ConfigParoquia,
  oportunidadesMap?: Map<string, OportunidadesMembro>,
  dataJanelaHist?: string,
): ScoreBreakdown {
  const histMembro    = historico.filter((h) => h.membro_id === membro.id);
  const histAnterior  = histMembro.filter((h) => h.data < dataEvento);

  // Computações comuns
  const ultimaData = histAnterior.length > 0
    ? histAnterior.reduce((max, h) => h.data > max ? h.data : max, histAnterior[0].data)
    : null;
  const diasSemServir = ultimaData ? dateDiffDays(ultimaData, dataEvento) : 365;
  const count30d      = histMembro.filter((h) => h.data >= data30dAtras && h.data < dataEvento).length;

  // Penalidades por celebrações próximas (aplicadas em ambos os modos)
  const ontem      = somarDias(dataEvento, -1);
  const anteontem  = somarDias(dataEvento, -2);
  let penalidade = 0;
  const serviuHoje      = histMembro.some((h) => h.data === dataEvento);
  const serviuOntem     = histMembro.some((h) => h.data === ontem);
  const serviuAnteontem = histMembro.some((h) => h.data === anteontem);
  // Janela de 8 dias para capturar o mesmo dia-da-semana (domingos são exatamente 7 dias entre si)
  const semanaAtras     = somarDias(dataEvento, -8);
  const serviuNaSemana  = !serviuHoje && !serviuOntem && !serviuAnteontem &&
    histMembro.some((h) => h.data > semanaAtras && h.data < dataEvento);
  if (serviuHoje)            penalidade += PENALIDADE_MESMO_DIA;
  else if (serviuOntem)      penalidade += PENALIDADE_DIA_ANTERIOR;
  else if (serviuAnteontem)  penalidade += PENALIDADE_DOIS_DIAS;
  else if (serviuNaSemana)   penalidade += PENALIDADE_MESMA_SEMANA;

  // Penalidade progressiva de recência em modo COMUM (equidade).
  // Cobre a janela 9-30 dias, criando uma ponte suave entre a penalidade semanal
  // (25 pts ao dia 8) e a ausência de penalidade após 30 dias.
  // Sem isso, membros que serviram há 9-30 dias competiam sem penalidade contra
  // membros que estavam há mais tempo sem servir, causando monopolização.
  if (!modoSolenePrincipal && diasSemServir > 8 && diasSemServir <= 30) {
    // Decai linearmente: 25 pts no dia 9 → ~0 pts no dia 30
    penalidade += Math.round(PENALIDADE_PROGRESSIVA_MAX * (30 - diasSemServir) / 22);
  }

  // Bônus de prioridade_escala: aplicado APENAS em modo SOLENE/PRINCIPAL (seleção por mérito).
  // Em modo COMUM (equidade), todos os membros têm oportunidade igual independente de cargo.
  // Incluí-lo em equidade criava monopolização sistemática pelos membros de prioridade "alta".
  let prioridadeBonus = 0;
  if (modoSolenePrincipal) {
    const prio = membro.prioridade_escala;
    if (prio === "alta") prioridadeBonus = config?.prioridade_bonus_alto ?? 15;
    else if (prio === "media") prioridadeBonus = config?.prioridade_bonus_medio ?? 8;
  }

  const breakdown: ScoreBreakdown = {
    tempo_sem_servir:    0,
    participacao_recente: 0,
    frequencia_historica: 0,
    ranking_bonus:       0,
    aleatoriedade:       0,
    rotacao_funcao:      0,
    experiencia_funcao:  0,
    score_merito:        0,
    taxa_presenca_score: 0,
    formacao_score:      0,
    bonus_preferencial:  0,
    penalidade:          Math.round(penalidade),
    prioridade_bonus:    Math.round(prioridadeBonus),
    total:               0,
    modo:                modoSolenePrincipal ? "solene_principal" : "comum",
  };

  let raw: number;

  if (modoSolenePrincipal) {
    // ── Modo SOLENE_PRINCIPAL: mérito + rodízio ─────────────────────────────
    // 1. Rodízio nesta função específica (25%) — dias desde última vez aqui
    const histNaFuncao = histAnterior.filter((h) => h.ministerio_id === funcao.ministerio_id);
    const ultimaNaFuncao = histNaFuncao.length > 0
      ? histNaFuncao.reduce((max, h) => h.data > max ? h.data : max, histNaFuncao[0].data)
      : null;
    const diasSemFuncao = ultimaNaFuncao ? dateDiffDays(ultimaNaFuncao, dataEvento) : 365;
    const rotacaoFuncao = Math.min(diasSemFuncao, CAP_DIAS_ROTACAO_FUNC) / CAP_DIAS_ROTACAO_FUNC * 100;

    // 2. Experiência nesta função (20%) — mais vezes = mais qualificado
    const totalNaFuncao   = histNaFuncao.length;
    const maxNaFuncao     = stats.maxPorFuncao[funcao.ministerio_id] ?? 1;
    const experienciaFuncao = maxNaFuncao > 0 ? (totalNaFuncao / maxNaFuncao) * 100 : 0;

    // 3. Score de mérito (25%) — maior score = melhor em solenidades
    const scoreMerito = stats.maxDbScore > 0 ? (membro.score / stats.maxDbScore) * 100 : 0;

    // 4. Taxa de presença nas convocações (15%) — confirmou presença com consistência
    const taxaPresenca = membro.taxa_presenca ?? 0; // 0–1
    const taxaPresencaScore = taxaPresenca * 100;

    // 5. Participação em formações (15%) — comprometimento pastoral
    const formacoes = membro.formacao_participacoes ?? 0;
    const formacaoScore = Math.min(formacoes, CAP_FORMACOES_6M) / CAP_FORMACOES_6M * 100;

    // 6. Bônus preferencial solene (fixo, configurável)
    const bonusPreferencial = ehPreferencialSolene ? (config?.bonus_preferencial_solene ?? 20) : 0;

    // Pesos: 25% rodízio + 20% experiência + 25% mérito + 15% presença + 15% formação
    raw = 0.25 * rotacaoFuncao + 0.20 * experienciaFuncao + 0.25 * scoreMerito
        + 0.15 * taxaPresencaScore + 0.15 * formacaoScore;

    breakdown.rotacao_funcao     = Math.round(rotacaoFuncao);
    breakdown.experiencia_funcao = Math.round(experienciaFuncao);
    breakdown.score_merito       = Math.round(scoreMerito);
    breakdown.taxa_presenca_score = Math.round(taxaPresencaScore);
    breakdown.formacao_score     = Math.round(formacaoScore);
    breakdown.bonus_preferencial = Math.round(bonusPreferencial);

    // Solenidade: sem penalidade (seleção por mérito puro) e sem cap em 100
    // para que bonusPreferencial e prioridadeBonus sejam efetivos acima de scores base altos.
    breakdown.penalidade = 0; // não aplicada — zera para não mislead o breakdown
    breakdown.total = Math.max(0, Math.round(raw + bonusPreferencial + prioridadeBonus));

  } else {
    // ── Modo COMUM: equilíbrio de oportunidades ─────────────────────────────
    // 1. Participação recente / equidade S2 (40%)
    //    Quando oportunidadesMap está disponível: usa equidade proporcional (S2).
    //    Caso contrário: fallback para participacaoRecente (recência 30d).
    //    Casos especiais:
    //      oportunidades = 0  → fallback (sem dado; não dá vantagem nem penalidade)
    //      recebidas > oportunidades → capeado em oportunidades (dado inconsistente;
    //                                  tratado como aproveitamento máximo = equidade mínima)
    let participacaoRecente: number;
    let s2Equidade: number | undefined;
    let s2Oportunidades: number | undefined;
    let s2Recebidas: number | undefined;
    const oport = oportunidadesMap?.get(membro.id);
    if (oport && oport.oportunidades > 0) {
      const recebidas    = Math.min(oport.escalas_recebidas, oport.oportunidades);
      const aproveitamento = recebidas / oport.oportunidades;
      s2Equidade       = Math.round((1 - aproveitamento) * 100); // 100 = nunca recebeu; 0 = recebeu tudo
      s2Oportunidades  = oport.oportunidades;
      s2Recebidas      = recebidas;
      participacaoRecente = s2Equidade;
    } else {
      // Fallback: sem mapa ou oportunidades = 0 → fórmula original (recência 30d)
      participacaoRecente = Math.max(0, (1 - count30d / CAP_PARTICIPACOES_30D) * 100);
    }

    // 2. Tempo sem servir qualquer função (30%) — mais = maior prioridade
    const tempoSemServir = Math.min(diasSemServir, CAP_DIAS_SEM_SERVIR) / CAP_DIAS_SEM_SERVIR * 100;

    // 3. Score de equidade (10%) — menor score = maior prioridade (redistribuição)
    const rankingBonus = stats.maxDbScore > 0 ? (1 - membro.score / stats.maxDbScore) * 100 : 0;

    // 4. Equidade de oportunidade (10%) — ratio normalizado por ministérios: menos = maior prioridade.
    // Usa conv/nMinistérios em vez de conv bruto: membro com 10 escalas em 5 funções
    // (ratio=2) tem prioridade maior que membro com 10 escalas em 1 função (ratio=10),
    // refletindo que o primeiro serviu proporcionalmente menos à sua disponibilidade.
    // B7: usa janela de CAP_HIST_JANELA_DIAS para evitar penalidade permanente por
    // participações antigas — coerente com maxRatioOportunidade de computeGrupoStats.
    const histJanela   = dataJanelaHist
      ? histAnterior.filter((h) => h.data >= dataJanelaHist)
      : histAnterior;
    const nMinisterios = Math.max(membro.ministerio_ids.length, 1);
    const ratioMembro  = histJanela.length / nMinisterios;
    const frequenciaHistorica = stats.maxRatioOportunidade > 0
      ? (1 - ratioMembro / stats.maxRatioOportunidade) * 100
      : 100;

    // Pesos equidade: 40% recência 30d + 35% tempo sem servir + 15% ranking inverso +
    // 10% frequência histórica (redistribuição longo prazo).
    // Aleatoriedade removida: era irreprodutível e causava concentração em membros
    // com score alto por acúmulo de sorte, violando o princípio de equidade de oportunidades.
    raw = 0.40 * participacaoRecente + 0.35 * tempoSemServir + 0.15 * rankingBonus +
          0.10 * frequenciaHistorica;

    // Penalidade de presença em modo COMUM: ELEGIBILIDADE ≠ PRIORIZAÇÃO.
    // Taxa de presença baixa reduz score (membro fica em Pool1, só cai abaixo de quem
    // tem boa presença), mas não exclui. Threshold neutro = 0.75; abaixo disso,
    // penalidade proporcional de até 15 pts. Sem taxa_presenca → neutro (sem penalidade).
    const taxaPresencaCOMUM = membro.taxa_presenca;
    if (typeof taxaPresencaCOMUM === "number" && taxaPresencaCOMUM < 0.75) {
      penalidade += Math.round((0.75 - taxaPresencaCOMUM) / 0.75 * 15);
    }

    breakdown.participacao_recente = Math.round(participacaoRecente);
    breakdown.tempo_sem_servir     = Math.round(tempoSemServir);
    breakdown.ranking_bonus        = Math.round(rankingBonus);
    breakdown.frequencia_historica = Math.round(frequenciaHistorica);
    breakdown.aleatoriedade        = 0;
    if (s2Equidade !== undefined) {
      breakdown.s2_equidade      = s2Equidade;
      breakdown.s2_oportunidades = s2Oportunidades;
      breakdown.s2_recebidas     = s2Recebidas;
    }

    breakdown.total = Math.max(0, Math.round(raw - penalidade + prioridadeBonus));
  }

  return breakdown;
}

// ── getFuncoesAdicionais ──────────────────────────────────────────────────────

export function getFuncoesAdicionais(
  contexto: ContextoEscala,
  funcoes_existentes: FuncaoNecessaria[],
  ministerios_disponiveis: MinisterioBase[],
  config: ConfigParoquia,
): FuncaoNecessaria[] {
  const adicionais: FuncaoNecessaria[] = [];
  const ids_existentes = new Set(funcoes_existentes.map((f) => f.ministerio_id));
  const domingo = ehDomingo(contexto.data);

  function addSeFaltando(termos: string[], quantidade: number) {
    const min = ministerios_disponiveis.find((m) => m.ativo && nomeContem(m.nome, termos));
    if (min && !ids_existentes.has(min.id)) {
      adicionais.push({ ministerio_id: min.id, ministerio_nome: min.nome, quantidade });
      ids_existentes.add(min.id);
    }
  }

  if (contexto.tem_adoracao && !domingo) {
    if (config.usa_turibulo !== false) addSeFaltando(TERMOS_ACESSORIOS.turibulo, 1);
    if (config.usa_naveta   !== false) addSeFaltando(TERMOS_ACESSORIOS.naveta, 1);
  }
  if (contexto.tem_bispo) {
    if (config.usa_baculifero !== false) addSeFaltando(TERMOS_ACESSORIOS.baculifero, 1);
    if (config.usa_mitrifero  !== false) addSeFaltando(TERMOS_ACESSORIOS.mitrifero, 1);
  }
  if (!config.usa_tochas) {
    return adicionais.filter((f) => !nomeContem(f.ministerio_nome, TERMOS_ACESSORIOS.tocha));
  }
  return adicionais;
}

// ── Pool helpers ──────────────────────────────────────────────────────────────

type LimitePools = {
  acimaLimiteSemanal: Set<string>;
  acimaLimiteMensal:  Set<string>;
};

function computeLimitePools(
  membros: MembroEngine[],
  historico: HistoricoRecente[],
  dataEvento: string,
  config?: ConfigParoquia,
): LimitePools {
  const acimaLimiteSemanal = new Set<string>();
  const acimaLimiteMensal  = new Set<string>();

  if (!config?.limite_semanal && !config?.limite_mensal) {
    return { acimaLimiteSemanal, acimaLimiteMensal };
  }

  const semanaInicio = somarDias(dataEvento, -7);
  const mesInicio    = somarDias(dataEvento, -30); // janela móvel 30d (não mês calendário)

  for (const m of membros) {
    const histM = historico.filter((h) => h.membro_id === m.id);

    if (config?.limite_semanal) {
      const cnt = histM.filter((h) => h.data >= semanaInicio && h.data < dataEvento).length;
      if (cnt >= config.limite_semanal) acimaLimiteSemanal.add(m.id);
    }
    if (config?.limite_mensal) {
      const cnt = histM.filter((h) => h.data >= mesInicio && h.data < dataEvento).length;
      if (cnt >= config.limite_mensal) acimaLimiteMensal.add(m.id);
    }
  }

  return { acimaLimiteSemanal, acimaLimiteMensal };
}

// ── alocarMembros ─────────────────────────────────────────────────────────────

export function alocarMembros(
  funcoes: FuncaoNecessaria[],
  membros: MembroEngine[],
  indisponibilidades: IndisponibilidadeEngine[],
  contexto: ContextoEscala,
  historicoRecente: HistoricoRecente[] = [],
  config?: ConfigParoquia,
  preferenciaisSolene: PreferencialSolene[] = [],
  incompatMap?: Map<string, Set<string>>,
  ignorarIndisponibilidades = false,
  oportunidadesMap?: Map<string, Map<string, OportunidadesMembro>>,
  extras?: {
    /** Membros já escalados em OUTRA celebração do mesmo dia (bloqueio obrigatório). */
    ocupadosNoDia?: ReadonlySet<string>;
    /** Membros que marcaram "não posso" nesta missa (bloqueio obrigatório, motivo próprio). */
    naoPodeMissa?: ReadonlySet<string>;
    /**
     * Missa Solene: membros com presença confirmada na última formação. Só eles podem
     * ser escalados quando a celebração é solene. undefined = regra desligada.
     */
    aptosSolene?: ReadonlySet<string>;
  },
): ResultadoAlocacao {
  const alocacoes:        MembroAlocado[]  = [];
  const alertas:          string[]         = [];
  const detalhesPorFuncao: DetalheFuncao[] = [];
  const insights:         InsightFuncao[]  = [];
  const ja_alocados = new Set<string>();

  const data30dAtras  = somarDias(contexto.data, -30);
  const dataJanelaHist = somarDias(contexto.data, -CAP_HIST_JANELA_DIAS);
  const stats         = computeGrupoStats(membros, historicoRecente, data30dAtras, contexto.data, dataJanelaHist);
  const ontemStr     = somarDias(contexto.data, -1);
  const amanhaStr    = somarDias(contexto.data, 1);
  // Repetição consecutiva (regra da paróquia): obrigatória. Bloqueia quem serviu ontem e
  // quem já está escalado amanhã (escalas futuras que já existem no histórico).
  const diasAdjacentes: Set<string> | undefined = config?.impedir_repeticao_seguida
    ? new Set(historicoRecente.filter((h) => h.data === ontemStr || h.data === amanhaStr).map((h) => h.membro_id))
    : undefined;
  const ehSolene     = ehMissaSolene(contexto.tipo, contexto.solene, contexto.tem_bispo);
  const aptosSolene  = ehSolene ? extras?.aptosSolene : undefined;

  const { acimaLimiteSemanal, acimaLimiteMensal } = computeLimitePools(membros, historicoRecente, contexto.data, config);

  // Compatibilidade retroativa: membros com forcar_escalacao_solene viram preferenciaisSolene
  // para todas as funções com relevancia=principal (sem hardcode de nome de função).
  const preferenciaisEfetivos: PreferencialSolene[] = [...preferenciaisSolene];
  if (preferenciaisSolene.length === 0) {
    for (const m of membros) {
      if (m.forcar_escalacao_solene) {
        for (const funcao of funcoes) {
          if ((funcao.relevancia ?? "normal") === "principal") {
            preferenciaisEfetivos.push({ ministerio_id: funcao.ministerio_id, membro_id: m.id });
          }
        }
      }
    }
  }

  // Ordena funções por ordem_prioridade (menor = mais importante = processa primeiro)
  const funcoesOrdenadas = [...funcoes].sort(
    (a, b) => (a.ordem_prioridade ?? 0) - (b.ordem_prioridade ?? 0),
  );

  // Contadores globais de gênero — distribuição calculada sobre TODAS as funções,
  // não por função isolada. Isso evita que funções de 1 vaga com Math.round(0.5)=1
  // sempre priorizem masculino.
  const totalVagasGlobal = funcoesOrdenadas.reduce((s, f) => s + f.quantidade, 0);
  let mascGlobal = 0;
  let femGlobal  = 0;

  for (const [idxFuncao, funcao] of funcoesOrdenadas.entries()) {
    const jaNestaFuncao = alocacoes.filter((a) => a.ministerio_id === funcao.ministerio_id).length;
    let vagas = funcao.quantidade - jaNestaFuncao;
    if (vagas <= 0) {
      detalhesPorFuncao.push({
        ministerio_id:   funcao.ministerio_id,
        ministerio_nome: funcao.ministerio_nome,
        solicitados:     funcao.quantidade,
        alocados:        jaNestaFuncao,
      });
      continue;
    }

    // Missa Solene: TODAS as funções são distribuídas por mérito (S4: rodízio de
    // solenidades + experiência + mérito + presença + formação), decisão da coordenação
    // em 07/12/2026. Fora das solenes, só funções principais com modo_selecao='merito'.
    const modoSolenePrincipal = ehSolene;

    const preferenciaisDaFuncao = new Set(
      preferenciaisEfetivos
        .filter((p) => p.ministerio_id === funcao.ministerio_id)
        .map((p) => p.membro_id),
    );

    // Contadores de exclusão
    const excluidos = { sem_vinculo: 0, indisponibilidade: 0, dia_semana: 0, funcao_nao_pode: 0, atuacao: 0, ja_alocado: 0, acima_limite: 0, solenidade_recente: 0, intervalo_minimo: 0, suspenso: 0, mesmo_dia: 0, dia_adjacente: 0, incompativel: 0 };
    // Contagem por motivo obrigatório (regra central) — usada para explicar vagas vazias.
    const motivos: Partial<Record<MotivoInelegivel, number>> = {};

    // ── Separação em pools progressivos ─────────────────────────────────────
    // Pool 1: apto + abaixo de ambos os limites + não alocado
    // Pool 2: apto + acima limite semanal mas abaixo mensal + não alocado
    // Pool 3: apto + acima limite mensal + não alocado (último recurso)
    // Pool 4: já alocado em outra função MAS funcao.duplicidade_permitida=true
    // Pool 5: excluído por intervalo_minimo_dias — usado só se pools 1-4 não bastam

    const pool1: MembroEngine[] = [];
    const pool1b: MembroEngine[] = []; // serviu na última solenidade desta função (rodízio de solenidades)
    const pool2: MembroEngine[] = [];
    const pool3: MembroEngine[] = [];
    const pool4: MembroEngine[] = []; // multi-função (duplicidade)
    const pool5: MembroEngine[] = []; // intervalo mínimo violado (alerta ao coordenador)

    // Última solenidade da pastoral (qualquer função) — base para rodízio entre solenidades.
    // Usa tipo_evento='solene' para distinguir de escalas comuns.
    // Respeita data_corte_rodizio: solenidades anteriores ao corte são ignoradas no rodízio.
    // Intencionalmente NÃO filtra por ministerio_id: quem serviu em qualquer função na última
    // solenidade entra em pool1b para ESTA função também, distribuindo oportunidades.
    const dataCorteRodizio = contexto.data_corte_rodizio ?? null;
    const ultimaDataSolene = modoSolenePrincipal
      ? (historicoRecente
          .filter((h) =>
            h.tipo_evento === "solene" &&
            h.data < contexto.data &&
            (dataCorteRodizio === null || h.data >= dataCorteRodizio)
          )
          .map((h) => h.data)
          .sort()
          .at(-1) ?? null)
      : null;
    // Membros que serviram em QUALQUER função na última solenidade (respeitando o corte)
    const serviramNaUltimaSolene = ultimaDataSolene
      ? new Set(historicoRecente
          .filter((h) =>
            h.data === ultimaDataSolene &&
            h.tipo_evento === "solene" &&
            (dataCorteRodizio === null || h.data >= dataCorteRodizio)
          )
          .map((h) => h.membro_id))
      : new Set<string>();

    for (const m of membros) {
      // Restrições OBRIGATÓRIAS: regra central, a mesma usada pela cobertura mínima e pela validação final.
      const motivo = avaliarElegibilidade(m, funcao, {
        data:                      contexto.data,
        indisponibilidades,
        ocupadosNoDia:             extras?.ocupadosNoDia,
        naoPodeMissa:              extras?.naoPodeMissa,
        diasAdjacentes,
        jaNaCelebracao:            ja_alocados,
        incompat:                  incompatMap,
        ignorarIndisponibilidades,
        duplicidadePermitida:      funcao.duplicidade_permitida,
        aptosSolene,
      });
      if (motivo) {
        motivos[motivo] = (motivos[motivo] ?? 0) + 1;
        if (motivo === "sem_vinculo") excluidos.sem_vinculo++;
        else if (motivo === "funcao_nao_pode") excluidos.funcao_nao_pode++;
        else if (motivo === "atuacao") excluidos.atuacao++;
        else if (motivo === "suspenso") excluidos.suspenso++;
        else if (motivo === "mesmo_dia") excluidos.mesmo_dia++;
        else if (motivo === "dia_adjacente") excluidos.dia_adjacente++;
        else if (motivo === "incompativel") excluidos.incompativel++;
        else if (motivo === "ja_na_celebracao") excluidos.ja_alocado++;
        else excluidos.indisponibilidade++;
        continue;
      }
      // Restrição por dia da semana: preferência (penalidade de score em calcularScore()), não exclusão.
      if (config?.intervalo_minimo_dias && config.intervalo_minimo_dias > 0) {
        const limite = somarDias(contexto.data, -config.intervalo_minimo_dias);
        if (historicoRecente.some((h) => h.membro_id === m.id && h.data >= limite && h.data < contexto.data)) {
          excluidos.intervalo_minimo++;
          if (!ja_alocados.has(m.id)) pool5.push(m);
          continue;
        }
      }

      if (ja_alocados.has(m.id)) {
        excluidos.ja_alocado++;
        if (funcao.duplicidade_permitida) pool4.push(m);
        continue;
      }

      const acimaSemanal = acimaLimiteSemanal.has(m.id);
      const acimaMensal  = acimaLimiteMensal.has(m.id);

      if (acimaMensal) {
        excluidos.acima_limite++;
        pool3.push(m);
      } else if (acimaSemanal) {
        excluidos.acima_limite++;
        pool2.push(m);
      } else if (modoSolenePrincipal && serviramNaUltimaSolene.has(m.id)) {
        // De-priorizado: serviu na última solenidade desta função — preferir quem não serviu
        excluidos.solenidade_recente++;
        pool1b.push(m);
      } else {
        pool1.push(m);
      }
    }

    // ── Função de scoring e seleção por pool ─────────────────────────────────
    const selecionados: Array<{ membro: MembroEngine; breakdown: ScoreBreakdown; diasSemServir: number; count30d: number; totalHist: number; forcado: boolean }> = [];

    function scorePool(pool: MembroEngine[], forcado: boolean) {
      return pool.map((m) => {
        const hist = historicoRecente.filter((h) => h.membro_id === m.id);
        const histAnterior = hist.filter((h) => h.data < contexto.data);
        const ultimaData = histAnterior.length > 0
          ? histAnterior.reduce((max, h) => h.data > max ? h.data : max, histAnterior[0].data)
          : null;
        const diasSemServir = ultimaData ? dateDiffDays(ultimaData, contexto.data) : 365;
        const count30d      = hist.filter((h) => h.data >= data30dAtras && h.data < contexto.data).length;
        const totalHist     = histAnterior.length;

        const breakdown = calcularScore(
          m, funcao, historicoRecente, contexto.data, data30dAtras, stats,
          modoSolenePrincipal, preferenciaisDaFuncao.has(m.id), config,
          oportunidadesMap?.get(funcao.ministerio_id),
          dataJanelaHist,
        );

        // Bonus variedade de ministério (apenas modo comum)
        if (!modoSolenePrincipal && config?.variedade_ministerio && histAnterior.length > 0) {
          const ultimaEntry = histAnterior.reduce((acc, h) => h.data > acc.data ? h : acc, histAnterior[0]);
          if (ultimaEntry.ministerio_id !== funcao.ministerio_id) {
            breakdown.total = Math.min(100, breakdown.total + 8);
          }
        }

        // Penalidade por restrição de dia da semana: membro prefere não servir neste dia,
        // mas fica em Pool1 para garantir ao menos uma escalação no período.
        // 20 pts = cai abaixo de candidatos sem restrição, mas serve quando os demais já serviram.
        // Aplicado também em solenidades (funções principais): respeita a restrição declarada.
        if (m.restricoes_dia_semana?.includes(getDiaSemana(contexto.data))) {
          breakdown.penalidade = (breakdown.penalidade ?? 0) + 20;
          breakdown.total = Math.max(0, breakdown.total - 20);
        }

        return { membro: m, breakdown, diasSemServir, count30d, totalHist, forcado };
      }).sort((a, b) => {
        const diff = b.breakdown.total - a.breakdown.total;
        if (diff !== 0) return diff;
        // Tiebreaker determinístico por data: membros com score idêntico rodam
        // em ordem diferente a cada data, evitando que o mesmo membro sempre
        // ganhe por posição fixa no array (ordem de entrega do banco).
        return simpleHash(a.membro.id + contexto.data) - simpleHash(b.membro.id + contexto.data);
      });
    }

    // Ordena o pool por prioridade de gênero (alvos GLOBAIS) sem fatiar.
    // Retorna a lista COMPLETA reordenada: cota masculina → cota feminina →
    // neutros (sexo null) → excedente de gênero.
    // A fatiação ocorre DEPOIS, durante a seleção integrada com incompat,
    // garantindo que candidatos válidos do pool não sejam descartados antes
    // de haver chance de substituir um rejeitado.
    function ordenarPorGenero(
      scored: ReturnType<typeof scorePool>,
      mascJa: number,
      femJa: number,
      totalVagas: number,
    ): typeof scored {
      const mascPct = config?.distribuicao_masc_pct;
      if (mascPct === undefined || scored.length < 1) return scored;

      const alvoMascTotal    = Math.round(totalVagas * mascPct / 100);
      const alvoFemTotal     = totalVagas - alvoMascTotal;
      const alvoMascRestante = Math.max(0, alvoMascTotal - mascJa);
      const alvoFemRestante  = Math.max(0, alvoFemTotal  - femJa);

      const machos   = scored.filter((c) => c.membro.sexo === "M");
      const femeas   = scored.filter((c) => c.membro.sexo === "F");
      const neutros  = scored.filter((c) => c.membro.sexo !== "M" && c.membro.sexo !== "F");

      // Ordem de preferência: cota M → cota F → neutros → excedente M → excedente F
      return [
        ...machos.slice(0, alvoMascRestante),
        ...femeas.slice(0, alvoFemRestante),
        ...neutros,
        ...machos.slice(alvoMascRestante),
        ...femeas.slice(alvoFemRestante),
      ];
    }

    // Pontua todos os pools UMA vez — evita double Math.random() entre seleção e insights
    const scored1  = scorePool(pool1, false);
    const scored1b = scorePool(pool1b, false); // solenidade recente (rodízio)
    const scored2  = scorePool(pool2, false);
    const scored3  = scorePool(pool3, true);
    const scored4  = scorePool(pool4, true);
    const scored5  = scorePool(pool5, true); // intervalo mínimo violado

    // ── Escassez real nas próximas funções desta celebração ──────────────────
    // Um candidato é "crítico" quando é indispensável para uma função ainda não
    // processada: sem ele, essa função ficaria com menos elegíveis do que vagas.
    // Críticos vão para o fim da fila (depois dos não críticos dos pools 1–4),
    // para que a escolha desta função não esvazie a próxima (ex.: Ce. Padre
    // consumir o único cerimoniário possível de Ce. Leitores).
    const criticos = new Set<string>();
    for (const outra of funcoesOrdenadas.slice(idxFuncao + 1)) {
      const faltamOutra = outra.quantidade - alocacoes.filter((a) => a.ministerio_id === outra.ministerio_id).length;
      if (faltamOutra <= 0) continue;
      const elegOutra = membros.filter((m) => !ja_alocados.has(m.id) && avaliarElegibilidade(m, outra, {
        data: contexto.data, indisponibilidades, ocupadosNoDia: extras?.ocupadosNoDia,
        naoPodeMissa: extras?.naoPodeMissa, diasAdjacentes,
        jaNaCelebracao: ja_alocados, incompat: incompatMap, ignorarIndisponibilidades, aptosSolene,
      }) === null);
      if (elegOutra.length <= faltamOutra) elegOutra.forEach((m) => criticos.add(m.id));
    }
    const naoCritico = (s: ReturnType<typeof scorePool>) => s.filter((c) => !criticos.has(c.membro.id));
    const critico    = (s: ReturnType<typeof scorePool>) => s.filter((c) => criticos.has(c.membro.id));

    // Contadores por função (para alerta de proporção e atualização do global)
    const totalVagasFuncao = vagas;
    let mascSelecionados = 0;
    let femSelecionados  = 0;

    // Seleção progressiva: ordena por gênero com contadores GLOBAIS (inclui funções já
    // processadas) para evitar que funções de 1 vaga sempre priorizem o mesmo gênero.
    // Suspensos nunca entram (regra central). Ordem: não críticos dos pools 1–4, críticos
    // dos pools 1–4, depois o intervalo mínimo (pool 5, com alerta). Sem críticos, a ordem é
    // exatamente a dos pools 1 → 5.
    const filaPools: Array<readonly [number, ReturnType<typeof scorePool>]> = [
      [0, naoCritico(scored1)], [1, naoCritico(scored1b)], [2, naoCritico(scored2)], [3, naoCritico(scored3)], [4, naoCritico(scored4)],
      [0, critico(scored1)],    [1, critico(scored1b)],    [2, critico(scored2)],    [3, critico(scored3)],    [4, critico(scored4)],
      [5, naoCritico(scored5)], [5, critico(scored5)],
    ];
    for (const [poolIdx, scored] of filaPools) {
      if (vagas <= 0) break;
      const ordenados = ordenarPorGenero(
        scored as ReturnType<typeof scorePool>,
        mascGlobal + mascSelecionados,
        femGlobal  + femSelecionados,
        totalVagasGlobal,
      );

      const aprovados: typeof ordenados = [];
      // Incompatibilidade conferida contra TODOS os já escolhidos nesta função (todos os pools).
      const aprovadosIds = new Set<string>(selecionados.map((s) => s.membro.id));

      for (const c of ordenados) {
        if (aprovados.length >= vagas) break;
        const incompat = incompatMap?.get(c.membro.id);
        const conflito = incompat && [...aprovadosIds].some((id) => incompat.has(id));
        if (!conflito) {
          aprovados.push(c);
          aprovadosIds.add(c.membro.id);
          // Pool 1b: membro serviu na última solenidade desta função (fallback de rodízio)
          if (poolIdx === 1 && modoSolenePrincipal) {
            alertas.push(
              `ℹ "${funcao.ministerio_nome}": ${c.membro.nome} escalado mesmo tendo servido na última solenidade (rodízio esgotado).`,
            );
          }
          // Pool 5: emite alerta individualizado por membro alocado com intervalo violado
          if (poolIdx === 5) {
            alertas.push(
              `⚠ "${funcao.ministerio_nome}": ${c.membro.nome} escalado mesmo dentro do intervalo mínimo de ${config?.intervalo_minimo_dias} dias por falta de outros candidatos disponíveis.`,
            );
          }
        }
      }

      selecionados.push(...aprovados);
      mascSelecionados += aprovados.filter((c) => c.membro.sexo === "M").length;
      femSelecionados  += aprovados.filter((c) => c.membro.sexo === "F").length;
      vagas -= aprovados.length;
    }

    // Atualiza contadores globais de gênero para a próxima função
    mascGlobal += mascSelecionados;
    femGlobal  += femSelecionados;

    // Alerta de proporção consolidado — emitido UMA vez sobre o resultado final da função
    if (config?.distribuicao_masc_pct !== undefined && selecionados.length > 0) {
      const mascPct       = config.distribuicao_masc_pct;
      const alvoMascTotal = Math.round(totalVagasFuncao * mascPct / 100);
      const alvoFemTotal  = totalVagasFuncao - alvoMascTotal;
      if ((alvoMascTotal > 0 && mascSelecionados < alvoMascTotal) ||
          (alvoFemTotal  > 0 && femSelecionados  < alvoFemTotal)) {
        alertas.push(
          `⚠ "${funcao.ministerio_nome}": proporção ${mascPct}/${100 - mascPct} (M/F) — ` +
          `obtido M:${mascSelecionados} (alvo ${alvoMascTotal}), F:${femSelecionados} (alvo ${alvoFemTotal}).`,
        );
      }
    }

    // ── Registrar alocações ───────────────────────────────────────────────────
    const selecionadosIds = new Set(selecionados.map((c) => c.membro.id));

    for (const c of selecionados) {
      alocacoes.push({
        membro_id:    c.membro.id,
        membro_nome:  c.membro.nome,
        ministerio_id: funcao.ministerio_id,
        forcado:      c.forcado,
        motivo:       buildMotivo(c.diasSemServir, c.count30d, c.breakdown, c.forcado),
      });
      ja_alocados.add(c.membro.id);
    }

    // ── Diagnóstico / insights ────────────────────────────────────────────────
    // Reutiliza scores pré-calculados — sem novo Math.random()
    // pool5 incluído para diagnóstico completo (candidatos com intervalo_minimo violado)
    const todosScored = [...scored1, ...scored1b, ...scored2, ...scored3, ...scored5]
      .sort((a, b) => b.breakdown.total - a.breakdown.total);

    const buildInsightCandidato = (c: ReturnType<typeof scorePool>[number], escolhido: boolean): InsightCandidato => {
      // Determina motivo de exclusão específico
      let motivo_exclusao: string | undefined;
      if (!escolhido) {
        if (pool5.some((m) => m.id === c.membro.id)) {
          motivo_exclusao = `Dentro do intervalo mínimo de ${config?.intervalo_minimo_dias ?? 4} dias`;
        } else if (pool1b.some((m) => m.id === c.membro.id)) {
          motivo_exclusao = "Serviu na solenidade anterior (rodízio de oportunidades)";
        } else if (pool2.some((m) => m.id === c.membro.id)) {
          motivo_exclusao = "Acima do limite semanal (score inferior)";
        } else if (pool3.some((m) => m.id === c.membro.id)) {
          motivo_exclusao = "Acima do limite mensal (fallback)";
        } else {
          motivo_exclusao = "Score inferior";
        }
      }

      // Última solenidade do membro em QUALQUER função — igual ao critério do pool1b (respeita data_corte_rodizio).
      const ultimaSolene = historicoRecente
        .filter((h) =>
          h.membro_id === c.membro.id &&
          h.tipo_evento === "solene" &&
          h.data < contexto.data &&
          (dataCorteRodizio === null || h.data >= dataCorteRodizio)
        )
        .map((h) => h.data)
        .sort()
        .at(-1) ?? null;

      return {
        membro_id:             c.membro.id,
        nome:                  c.membro.nome,
        score_final:           c.breakdown.total,
        dias_sem_servir:       c.diasSemServir,
        participacoes_30d:     c.count30d,
        participacoes_total:   c.totalHist,
        breakdown:             c.breakdown,
        escolhido,
        motivo_exclusao,
        taxa_presenca_pct:     c.membro.taxa_presenca !== undefined ? Math.round(c.membro.taxa_presenca * 100) : undefined,
        formacao_participacoes: c.membro.formacao_participacoes,
        serviu_solene_anterior: serviramNaUltimaSolene.has(c.membro.id),
        ultima_solenidade:     ultimaSolene,
      };
    };

    const topCandidatos: InsightCandidato[] = todosScored.slice(0, 8).map((c) =>
      buildInsightCandidato(c, selecionadosIds.has(c.membro.id)),
    );

    const faltando = vagas; // vagas restantes após todos os pools
    let motivoVazio: string | undefined;
    if (faltando > 0) {
      const totalComVinculo = membros.filter((m) => m.ministerio_ids.includes(funcao.ministerio_id)).length;
      if (totalComVinculo === 0) {
        motivoVazio = `Nenhum membro possui vínculo com esta função`;
      } else if (excluidos.atuacao >= totalComVinculo) {
        motivoVazio = "Nenhum membro tem a atuação exigida";
      } else {
        // Motivo explícito: quantos dos membros com vínculo caíram em cada restrição obrigatória.
        const detalhe = descreverExclusoes(motivos);
        motivoVazio = `Nenhum candidato elegível entre os ${totalComVinculo} com vínculo` +
          (detalhe ? ` (${detalhe})` : " (todos já escalados ou incompatíveis)");
      }
      alertas.push(`⚠ Faltam ${faltando} para "${funcao.ministerio_nome}": ${motivoVazio}.`);
    }

    const alocadosFinal = selecionados.length + jaNestaFuncao;

    // Detecta repetição inevitável: algum escolhido serviu na semana anterior (penalidade >= 40)
    // E TODOS os candidatos de pool1 também possuem essa penalidade (ou pool1 estava vazio).
    // Verifica todos os selecionados para cobrir o caso quantidade > 1.
    let repeticaoInevitavel: InsightFuncao["repeticao_inevitavel"] | undefined;
    const repEntry = selecionados.find((s) => s.breakdown.penalidade >= PENALIDADE_MESMA_SEMANA);
    if (repEntry) {
      const todosPool1Penalizados =
        scored1.length > 0 && scored1.every((s) => s.breakdown.penalidade >= PENALIDADE_MESMA_SEMANA);
      if (pool1.length === 0 || todosPool1Penalizados) {
        repeticaoInevitavel = {
          membro_nome: repEntry.membro.nome,
          penalidade:  repEntry.breakdown.penalidade,
          total_pool1: pool1.length,
          total_pool5: pool5.length,
        };
        alertas.push(
          `⚠ "${funcao.ministerio_nome}": ${repEntry.membro.nome} repete da semana anterior` +
          ` — todos os ${pool1.length} candidato(s) de pool1 serviram nos últimos 7 dias` +
          (pool5.length > 0 ? `; ${pool5.length} candidato(s) no intervalo mínimo (pool5).` : "."),
        );
      }
    }

    detalhesPorFuncao.push({
      ministerio_id:   funcao.ministerio_id,
      ministerio_nome: funcao.ministerio_nome,
      solicitados:     funcao.quantidade,
      alocados:        alocadosFinal,
      motivo_vazio:    motivoVazio,
    });
    insights.push({
      ministerio_id:        funcao.ministerio_id,
      ministerio_nome:      funcao.ministerio_nome,
      solicitados:          funcao.quantidade,
      alocados:             alocadosFinal,
      candidatos_avaliados: todosScored.length,
      excluidos,
      top_candidatos:       topCandidatos,
      escolhidos:           topCandidatos.filter((c) => c.escolhido),
      motivo_vazio:         motivoVazio,
      ultima_data_solene:   ultimaDataSolene,
      repeticao_inevitavel: repeticaoInevitavel,
    });
  }

  return { alocacoes, alertas, detalhesPorFuncao, insights };
}

// ── buildMotivo ───────────────────────────────────────────────────────────────

function buildMotivo(
  diasSemServir: number,
  count30d: number,
  bd: ScoreBreakdown,
  forcado: boolean,
): string {
  const partes: string[] = [];
  if (diasSemServir >= 365) partes.push("sem histórico recente");
  else partes.push(`${diasSemServir}d sem servir`);
  partes.push(count30d === 0 ? "não serviu nos últimos 30d" : `${count30d} vez(es) nos últimos 30d`);
  if (bd.penalidade > 0) partes.push(`penalidade −${bd.penalidade}`);
  if (forcado) partes.push("fallback (acima do limite / multi-função)");
  const modoLabel = bd.modo === "solene_principal" ? " [solenidade/principal]" : "";
  return `Score ${bd.total}${modoLabel} — ${partes.join("; ")}`;
}
