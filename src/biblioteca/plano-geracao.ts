// ═══════════════════════════════════════════════════════════════════════════════
// Plano de geração de escalas de um período (Assistente de Geração).
//
// Lógica pura, sem React e sem banco: recebe os dados já carregados e devolve o
// plano. Usada pela simulação e pela gravação do assistente.
//
// Etapas:
//   1. Distribuição principal: celebrações em ordem de data/hora; em cada uma, as
//      funções são preenchidas da mais escassa (candidatos REALMENTE elegíveis)
//      para a menos escassa, pelo motor (alocarMembros).
//   2. Cobertura mínima: quem ficou sem escala entra numa vaga aberta ou no lugar
//      de quem tem 2+ escalas — só se a regra central o considerar elegível.
//   3. Validação final: cada atribuição é conferida contra a regra central; se
//      algo violar uma restrição obrigatória, é removido e avisado. Nada inválido
//      chega ao banco.
// ═══════════════════════════════════════════════════════════════════════════════

import { ehMissaSolene } from "./escala-engine";
import {
  generateEscalaWithAlertas,
  type AssignmentHistoryEntry,
  type FuncaoRestricao,
  type OportunidadesMembro,
} from "../lib/escala-engine";
import {
  avaliarElegibilidade,
  montarMapaIncompat,
  MOTIVO_INELEGIVEL_LABEL,
  type ContextoElegibilidade,
  type IndisponibilidadeElegibilidade,
  type MembroElegibilidade,
  type MotivoInelegivel,
} from "./elegibilidade-escala";

// ── Tipos ─────────────────────────────────────────────────────────────────────

export type MembroPlano = {
  id: string;
  nome: string;
  score: number;
  forcar_escalacao_solene: boolean;
  restricoes_dia_semana: number[];
  sexo: "M" | "F" | null;
  prioridade_escala: string;
  /** Suspenso pela regra de presença (FASE 6C): nunca é escalado. */
  suspenso?: boolean;
  taxa_presenca?: number;
  formacao_participacoes?: number;
};

export type MissaPadraoPlano = {
  id: string;
  dia_semana: number;
  recorrencia?: { tipo?: string } | null;
};

export type IndispPlano = IndisponibilidadeElegibilidade & {
  hora_inicio?: string | null;
  hora_fim?: string | null;
};

export type FuncaoCelebracao = {
  ministerio_id: string;
  ministerio_nome: string;
  ministerio_cor: string;
  quantidade: number;
  atuacoes_exigidas?: string[] | null;
};

export type CelebracaoPreview = {
  _id: string;
  titulo: string;
  data: string;
  hora_inicio: string | null;
  local: string | null;
  tipo: string;
  tipo_missa_id: string | null;
  solene: boolean;
  tem_adoracao: boolean;
  tem_bispo: boolean;
  missaPadraoId: string;
  funcoes: FuncaoCelebracao[];
  /** true = evento pontual; restrições semanais de dia da semana não se aplicam */
  esporadico?: boolean;
  /** Toda a pastoral paramentada: ao publicar, todos recebem aviso e confirmam ou recusam com justificativa. */
  todos_paramentados?: boolean;
};

export type FuncaoVagaDetalhe = {
  celebracao: string;
  data: string;
  ministerio_nome: string;
  solicitados: number;
  alocados: number;
  motivo?: string;
};

export type MembroCobertura = {
  id: string;
  nome: string;
  escalas: number;
  oportunidades: number;
  taxa: number;
  /** Por que o membro ficou sem escala (apenas quando escalas=0) */
  motivo_sem_escala?: string;
};

export type PlanoCelebracao = {
  cel: CelebracaoPreview;
  alocacoes: { membro_id: string; ministerio_id: string }[];
  funcoesVagas: FuncaoVagaDetalhe[];
  semFuncoes: boolean;
  alertas: string[];
  indispEfetivas: IndispPlano[];
};

export type DistribuicaoMembro = {
  id: string; nome: string; count: number; oportunidades: number; taxa: number;
  grupo?: "acolito" | "cerimonario" | null;
};

export type SimulacaoResultado = {
  plano: PlanoCelebracao[];
  sumario: {
    totalCelebracoes: number;
    celebracoesCompletas: number;
    celebracoesIncompletas: number;
    celebracoesSemFuncoes: number;
    totalFuncoes: number;
    funcoesPreenchidas: number;
    funcoesVagas: number;
    membrosEscalados: number;
    /** Membros com oportunidades reais mas que ainda ficaram com 0 escalas */
    membrosElegiveisSemEscala: MembroCobertura[];
    /** Membros sem nenhuma oportunidade válida no período (verdadeiramente inelegíveis) */
    membrosInelegiveis: MembroCobertura[];
    distribuicao: DistribuicaoMembro[];
    alertas: string[];
    /** true = S2 usou equidade real (RPC ok); false = usou fallback por recência */
    s2Ativo: boolean;
    /** Atribuições removidas pela validação final (deveria ser sempre 0). */
    violacoesRemovidas: number;
  };
};

export type EntradaPlano = {
  /** Lista FRESCA de membros ativos, com suspensos marcados (suspenso: true). */
  membros: MembroPlano[];
  /** ministerio_id → membro_ids com vínculo */
  membroMinisterios: Record<string, string[]>;
  membroAtuacoes: Record<string, string[]>;
  assignmentHistory: AssignmentHistoryEntry[];
  indisponibilidades: IndispPlano[];
  funcaoRestricoes: FuncaoRestricao[];
  /** missa_padrao_id → membro_ids que marcaram "não posso" */
  membroMissaRestricoes: Record<string, string[]>;
  incompatibilidades: { membro_a_id: string; membro_b_id: string }[];
  preferenciaisSolene: { ministerio_id: string; membro_id: string }[];
  missasPadrao: MissaPadraoPlano[];
  regrasEscala: Record<string, unknown> | null | undefined;
  usaTochas: boolean;
  /** Resultado de buildOportunidadesMap (S2); undefined = S2 indisponível. */
  oportunidadesMapBase?: Map<string, Map<string, OportunidadesMembro>>;
  /**
   * Missa Solene: membros com presença confirmada na última formação. Nas celebrações
   * solenes só eles podem ser escalados. undefined = nenhuma formação registrada (regra desligada).
   */
  aptosFormacaoSolene?: string[];
  /** IDs das atuações para agrupar o sumário (opcional). */
  atuacaoAcolitoId?: string;
  atuacaoCerimoniarioId?: string;
};

// ── Utilitários ───────────────────────────────────────────────────────────────

function somarDias(data: string, dias: number): string {
  const d = new Date(data + "T12:00:00");
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Bloqueio "brando" usado só nas ESTATÍSTICAS de oportunidade (sumário e ajuste do S2):
 * um período com hora termina antes de a celebração começar não conta como bloqueio.
 * Para decidir quem pode ser escalado vale sempre a regra central (avaliarElegibilidade).
 */
export function membroEstaBloqueado(
  membroId: string,
  celData: string,
  indisp: IndispPlano[],
  celHoraInicio?: string | null,
): boolean {
  return indisp.some((i) => {
    if (i.membro_id !== membroId || i.cancelada) return false;
    if (i.tipo === "intervalo" && i.data_fim) return celData >= i.data && celData <= i.data_fim;
    if (i.tipo === "periodo") {
      if (i.data !== celData) return false;
      if (!i.hora_fim || !celHoraInicio) return true;
      return celHoraInicio < i.hora_fim;
    }
    return i.data === celData;
  });
}

// ── Plano ─────────────────────────────────────────────────────────────────────

export function computarPlano(entrada: EntradaPlano, preVisualizacao: CelebracaoPreview[]): SimulacaoResultado {
  const {
    membros: membrosEfetivos, membroMinisterios, membroAtuacoes, assignmentHistory,
    indisponibilidades, funcaoRestricoes, membroMissaRestricoes, incompatibilidades,
    preferenciaisSolene, missasPadrao,
  } = entrada;
  const regras = (entrada.regrasEscala ?? {}) as Record<string, unknown>;
  const engineConfig = {
    usa_tochas:                entrada.usaTochas,
    limite_semanal:            regras.limite_semanal           as number  | undefined,
    limite_mensal:             regras.limite_mensal            as number  | undefined,
    impedir_repeticao_seguida: (regras.impedir_repeticao_consecutiva as boolean | undefined) ?? false,
    intervalo_minimo_dias:     regras.intervalo_minimo_dias    as number  | undefined,
    distribuicao_masc_pct:     regras.distribuicao_masc_pct   as number  | undefined,
    variedade_ministerio:      (regras.variedade_ministerio    as boolean | undefined) ?? false,
    prioridade_bonus_alto:     regras.prioridade_bonus_alto    as number  | undefined,
    prioridade_bonus_medio:    regras.prioridade_bonus_medio   as number  | undefined,
    bonus_preferencial_solene: regras.bonus_preferencial_solene as number | undefined,
  };

  // ── Elegibilidade central: dados por membro e contexto por celebração ───────
  const membroPara: Record<string, string[]> = {};
  for (const [minId, mids] of Object.entries(membroMinisterios)) {
    for (const mid of mids) (membroPara[mid] ??= []).push(minId);
  }
  // Mesma composição do motor: vínculo + restrições "pode"; "não pode" à parte.
  const elegMembro = new Map<string, MembroElegibilidade>();
  for (const m of membrosEfetivos) {
    const pode    = funcaoRestricoes.filter((r) => r.membro_id === m.id && r.tipo === "pode").map((r) => r.ministerio_id);
    const naoPode = funcaoRestricoes.filter((r) => r.membro_id === m.id && r.tipo === "nao_pode").map((r) => r.ministerio_id);
    elegMembro.set(m.id, {
      id: m.id,
      ministerio_ids: [...new Set([...(membroPara[m.id] ?? []), ...pode])],
      funcoes_nao_pode_ids: naoPode,
      atuacao_ids: membroAtuacoes[m.id] ?? [],
      suspenso: m.suspenso ?? false,
    });
  }
  const incompatMap = montarMapaIncompat(incompatibilidades);
  const aptosSolene = entrada.aptosFormacaoSolene ? new Set(entrada.aptosFormacaoSolene) : undefined;
  const aptosDaCel = (cel: CelebracaoPreview) =>
    aptosSolene && ehMissaSolene(cel.tipo, cel.solene, cel.tem_bispo) ? aptosSolene : undefined;

  function naoPodeMissaDe(cel: CelebracaoPreview): Set<string> {
    if (cel.esporadico) {
      const dow = new Date(cel.data + "T12:00:00").getDay();
      return new Set(missasPadrao
        .filter((mp) => mp.recorrencia?.tipo !== "esporadico" && mp.dia_semana === dow)
        .flatMap((mp) => membroMissaRestricoes[mp.id] ?? []));
    }
    return new Set(membroMissaRestricoes[cel.missaPadraoId] ?? []);
  }
  const naoPodeMissaCache = new Map<string, Set<string>>();
  const naoPodeMissa = (cel: CelebracaoPreview) => {
    if (!naoPodeMissaCache.has(cel._id)) naoPodeMissaCache.set(cel._id, naoPodeMissaDe(cel));
    return naoPodeMissaCache.get(cel._id)!;
  };

  /**
   * Contexto obrigatório de uma celebração a partir do histórico e de um conjunto de
   * atribuições do plano (outras celebrações). `alocacoesDaCel` = quem já está nela.
   */
  function contextoCelula(
    cel: CelebracaoPreview,
    outrasAtribuicoes: { membro_id: string; data: string }[],
    alocacoesDaCel: { membro_id: string }[],
  ): ContextoElegibilidade {
    const ontem = somarDias(cel.data, -1), amanha = somarDias(cel.data, 1);
    const ocupados = new Set<string>();
    const adjacentes = new Set<string>();
    for (const h of assignmentHistory) {
      const d = h.date?.slice(0, 10);
      if (!d) continue;
      if (d === cel.data) ocupados.add(h.memberId);
      else if (d === ontem || d === amanha) adjacentes.add(h.memberId);
    }
    for (const a of outrasAtribuicoes) {
      if (a.data === cel.data) ocupados.add(a.membro_id);
      else if (a.data === ontem || a.data === amanha) adjacentes.add(a.membro_id);
    }
    return {
      data:               cel.data,
      indisponibilidades,
      naoPodeMissa:       naoPodeMissa(cel),
      ocupadosNoDia:      ocupados,
      diasAdjacentes:     engineConfig.impedir_repeticao_seguida ? adjacentes : undefined,
      jaNaCelebracao:     new Set(alocacoesDaCel.map((a) => a.membro_id)),
      incompat:           incompatMap,
      aptosSolene:        aptosDaCel(cel),
    };
  }

  function elegivel(m: MembroPlano, f: FuncaoCelebracao, ctx: ContextoElegibilidade): MotivoInelegivel | null {
    const em = elegMembro.get(m.id);
    if (!em) return "sem_vinculo";
    return avaliarElegibilidade(em, f, ctx);
  }

  // Acumula histórico de alocações desta rodada (impede conflitos no mesmo dia)
  const batchHistory: AssignmentHistoryEntry[] = [];

  // Pré-calcula oportunidades elegíveis por membro no período (estatística do sumário)
  const membroOportunidades = new Map<string, number>();
  for (const cel of preVisualizacao) {
    const restr = [...naoPodeMissa(cel)].map((mid) => ({ membro_id: mid, data: cel.data }));
    const indispCel = [...indisponibilidades, ...restr];
    const aptosCel = aptosDaCel(cel);
    for (const m of membrosEfetivos) {
      if (m.suspenso) continue;
      if (aptosCel && !aptosCel.has(m.id)) continue;
      if (membroEstaBloqueado(m.id, cel.data, indispCel, cel.hora_inicio)) continue;
      const temVinculo = cel.funcoes.some((f) => elegMembro.get(m.id)?.ministerio_ids.includes(f.ministerio_id));
      if (!temVinculo) continue;
      membroOportunidades.set(m.id, (membroOportunidades.get(m.id) ?? 0) + 1);
    }
  }

  // ── S2: ajuste intra-lote das oportunidades históricas ──────────────────────
  const oportunidadesMapBase = entrada.oportunidadesMapBase;
  const s2Ativo = oportunidadesMapBase !== undefined;
  const batchOportunidades = new Map<string, Map<string, number>>();
  type BatchErEntry = { memberId: string; ministerioId: string; celebracaoId: string };
  const batchErHistory: BatchErEntry[] = [];

  function registrarOportunidadesBatch(celFuncoes: FuncaoCelebracao[], celData: string, indispCel: IndispPlano[], celHoraInicio?: string | null, aptos?: ReadonlySet<string>) {
    const funcoesPorMin = new Map<string, FuncaoCelebracao[]>();
    for (const f of celFuncoes) {
      if (!funcoesPorMin.has(f.ministerio_id)) funcoesPorMin.set(f.ministerio_id, []);
      funcoesPorMin.get(f.ministerio_id)!.push(f);
    }
    const diaSemana = new Date(celData + "T12:00:00").getDay();
    for (const m of membrosEfetivos) {
      if (aptos && !aptos.has(m.id)) continue;
      if (membroEstaBloqueado(m.id, celData, indispCel, celHoraInicio)) continue;
      if (m.restricoes_dia_semana?.includes(diaSemana)) continue;
      for (const [ministerioId, funcoes] of funcoesPorMin) {
        if (!membroPara[m.id]?.includes(ministerioId)) continue;
        if (funcaoRestricoes.some((r) => r.membro_id === m.id && r.ministerio_id === ministerioId && r.tipo === "nao_pode")) continue;
        const mAtuacoes = membroAtuacoes[m.id] ?? [];
        const temFuncaoElegivel = funcoes.some((f) => !f.atuacoes_exigidas?.length || mAtuacoes.some((a) => f.atuacoes_exigidas!.includes(a)));
        if (!temFuncaoElegivel) continue;
        if (!batchOportunidades.has(m.id)) batchOportunidades.set(m.id, new Map());
        const minMap = batchOportunidades.get(m.id)!;
        minMap.set(ministerioId, (minMap.get(ministerioId) ?? 0) + 1);
      }
    }
  }

  const plano: PlanoCelebracao[] = [];
  const todosAlertasGlobais: string[] = [];

  // ── 1. Distribuição principal ───────────────────────────────────────────────
  for (const cel of preVisualizacao) {
    if (cel.funcoes.length === 0) {
      plano.push({ cel, alocacoes: [], funcoesVagas: [], semFuncoes: true,
        alertas: ["Missa sem funções configuradas. Configure as funções antes de gerar."], indispEfetivas: indisponibilidades });
      continue;
    }
    if (membrosEfetivos.length === 0) {
      plano.push({ cel, alocacoes: [], funcoesVagas: [], semFuncoes: false, alertas: ["Nenhum membro ativo."], indispEfetivas: indisponibilidades });
      continue;
    }

    const restricaoMissa = [...naoPodeMissa(cel)].map((mid) => ({ membro_id: mid, data: cel.data }));
    const indispParaGeracao: IndispPlano[] = [...indisponibilidades, ...restricaoMissa];
    const membrosComAtuacoes = membrosEfetivos.map((m) => ({ ...m, atuacao_ids: membroAtuacoes[m.id] ?? [] }));

    // Escassez REAL: candidatos que passam em todas as restrições obrigatórias neste
    // momento da geração (atuação, indisponibilidade, "não posso", suspensão, outra
    // celebração no dia, dia anterior/seguinte). Menos candidatos → preenche primeiro.
    const ctxEscassez = contextoCelula(
      cel,
      batchHistory.map((h) => ({ membro_id: h.memberId, data: h.date! })),
      [],
    );
    const funcoesComCandidatos = cel.funcoes.map((f, ordemOriginal) => ({
      ...f,
      ordemOriginal,
      _candidatos: membrosEfetivos.filter((m) => elegivel(m, f, ctxEscassez) === null).length,
    }));
    funcoesComCandidatos.sort((a, b) => a._candidatos - b._candidatos || a.ordemOriginal - b.ordemOriginal);

    const funcoesPedido = funcoesComCandidatos.map((f, idx) => ({
      ministerio_id:    f.ministerio_id,
      quantidade:       f.quantidade,
      ministerio:       { id: f.ministerio_id, nome: f.ministerio_nome, cor: f.ministerio_cor },
      ordem_prioridade: idx,
      ...(f.atuacoes_exigidas?.length ? { atuacoes_exigidas: f.atuacoes_exigidas } : {}),
    }));

    let oportunidadesMapAjustado: Map<string, Map<string, OportunidadesMembro>> | undefined;
    if (oportunidadesMapBase) {
      oportunidadesMapAjustado = new Map();
      for (const [minId, minMap] of oportunidadesMapBase) {
        const ajustado = new Map<string, OportunidadesMembro>();
        for (const [memId, oport] of minMap) {
          const batchErCount = new Set(
            batchErHistory.filter((h) => h.memberId === memId && h.ministerioId === minId).map((h) => h.celebracaoId),
          ).size;
          const batchOpCount = batchOportunidades.get(memId)?.get(minId) ?? 0;
          ajustado.set(memId, {
            oportunidades:     oport.oportunidades     + batchOpCount,
            escalas_recebidas: oport.escalas_recebidas + batchErCount,
          });
        }
        oportunidadesMapAjustado.set(minId, ajustado);
      }
    }

    const resultado = generateEscalaWithAlertas(
      { titulo: cel.titulo, data: cel.data, tipo: cel.tipo, observacoes: null },
      funcoesPedido,
      membrosComAtuacoes,
      membroMinisterios,
      {
        history:             [...assignmentHistory, ...batchHistory],
        indisponibilidades,
        naoPodeMissa:        naoPodeMissa(cel),
        restricoes:          funcaoRestricoes,
        incompatibilidades,
        config:              engineConfig,
        solene:              cel.solene,
        tem_adoracao:        cel.tem_adoracao,
        tem_bispo:           cel.tem_bispo,
        preferenciaisSolene,
        oportunidadesMap:    oportunidadesMapAjustado,
        aptosFormacaoSolene: aptosDaCel(cel),
      },
    );

    resultado.sugestoes.forEach((s) => {
      batchHistory.push({ memberId: s.membro_id, ministerioId: s.ministerio_id, date: cel.data });
      batchErHistory.push({ memberId: s.membro_id, ministerioId: s.ministerio_id, celebracaoId: cel._id });
    });
    if (oportunidadesMapBase) registrarOportunidadesBatch(cel.funcoes, cel.data, indisponibilidades, cel.hora_inicio, aptosDaCel(cel));

    const funcoesVagas: FuncaoVagaDetalhe[] = resultado.detalhesPorFuncao
      .filter((d) => d.alocados < d.solicitados)
      .map((d) => ({
        celebracao: cel.titulo, data: cel.data, ministerio_nome: d.ministerio_nome,
        solicitados: d.solicitados, alocados: d.alocados, motivo: d.motivo_vazio,
      }));

    if (resultado.alertas.length > 0) todosAlertasGlobais.push(...resultado.alertas);
    plano.push({
      cel,
      alocacoes: resultado.sugestoes.map((s) => ({ membro_id: s.membro_id, ministerio_id: s.ministerio_id })),
      funcoesVagas, semFuncoes: false, alertas: resultado.alertas, indispEfetivas: indispParaGeracao,
    });
  }

  // ── 2. Cobertura mínima ─────────────────────────────────────────────────────
  const escalasContador = new Map<string, number>();
  for (const p of plano) for (const a of p.alocacoes) escalasContador.set(a.membro_id, (escalasContador.get(a.membro_id) ?? 0) + 1);

  const atribuicoesFora = (planoCel: PlanoCelebracao) =>
    plano.filter((p) => p !== planoCel).flatMap((p) => p.alocacoes.map((a) => ({ membro_id: a.membro_id, data: p.cel.data })));

  /**
   * Mesma regra central do motor (inclui suspensão, atuação exigida, "não posso",
   * indisponibilidade, outra celebração no dia e dias seguidos — antes e depois),
   * mais o intervalo mínimo de dias, que a cobertura mínima sempre respeitou.
   */
  function candidatoValido(m: MembroPlano, planoCel: PlanoCelebracao, f: FuncaoCelebracao): boolean {
    const ctx = contextoCelula(planoCel.cel, atribuicoesFora(planoCel), planoCel.alocacoes);
    if (elegivel(m, f, ctx) !== null) return false;
    if (engineConfig.intervalo_minimo_dias && engineConfig.intervalo_minimo_dias > 0) {
      const limite = somarDias(planoCel.cel.data, -engineConfig.intervalo_minimo_dias);
      const historico = [...assignmentHistory, ...batchHistory];
      if (historico.some((h) => h.memberId === m.id && h.date && h.date >= limite && h.date < planoCel.cel.data)) return false;
    }
    return true;
  }

  const celComCoberturaMinima = new Set<string>();
  const celKey = (p: PlanoCelebracao) => `${p.cel.data}|${p.cel.titulo}`;

  // Percorre a lista FRESCA (com suspensos marcados) — nunca uma lista em cache.
  for (const m of membrosEfetivos) {
    if (m.suspenso) continue;
    if ((escalasContador.get(m.id) ?? 0) > 0) continue;
    if ((membroOportunidades.get(m.id) ?? 0) === 0) continue;

    let coberto = false;

    // Fase 2: vaga aberta
    for (const planoCel of plano) {
      if (coberto) break;
      if (planoCel.semFuncoes || celComCoberturaMinima.has(celKey(planoCel))) continue;
      for (const f of planoCel.cel.funcoes) {
        const jaAlocados = planoCel.alocacoes.filter((a) => a.ministerio_id === f.ministerio_id).length;
        if (jaAlocados >= f.quantidade) continue;
        if (!candidatoValido(m, planoCel, f)) continue;
        planoCel.alocacoes.push({ membro_id: m.id, ministerio_id: f.ministerio_id });
        escalasContador.set(m.id, 1);
        planoCel.funcoesVagas = planoCel.funcoesVagas
          .map((v) => v.ministerio_nome === f.ministerio_nome ? { ...v, alocados: v.alocados + 1 } : v)
          .filter((v) => v.alocados < v.solicitados);
        planoCel.alertas.push(`ℹ ${m.nome} adicionado(a) para garantir ao menos uma escala no período.`);
        todosAlertasGlobais.push(`ℹ "${planoCel.cel.titulo}" (${planoCel.cel.data}): ${m.nome} — cobertura mínima (vaga aberta).`);
        celComCoberturaMinima.add(celKey(planoCel));
        coberto = true;
        break;
      }
    }
    if (coberto) continue;

    // Fase B: deslocamento de quem tem ≥2 escalas (quem sai fica com ≥1)
    for (const planoCel of plano) {
      if (coberto) break;
      if (planoCel.semFuncoes || celComCoberturaMinima.has(celKey(planoCel))) continue;
      for (const f of planoCel.cel.funcoes) {
        const ocupantes = planoCel.alocacoes.filter((a) => a.ministerio_id === f.ministerio_id);
        const candidatoDeslocamento = ocupantes
          .map((a) => ({ membro_id: a.membro_id, count: escalasContador.get(a.membro_id) ?? 0 }))
          .sort((a, b) => b.count - a.count)
          .find((a) => a.count >= 2);
        if (!candidatoDeslocamento) continue;

        // Avalia o novo membro com o deslocado já fora da celebração.
        const idxRem = planoCel.alocacoes.findIndex(
          (a) => a.membro_id === candidatoDeslocamento.membro_id && a.ministerio_id === f.ministerio_id,
        );
        if (idxRem === -1) continue;
        const [removido] = planoCel.alocacoes.splice(idxRem, 1);
        if (!candidatoValido(m, planoCel, f)) {
          planoCel.alocacoes.splice(idxRem, 0, removido);
          continue;
        }

        const nomeDeslocado = membrosEfetivos.find((x) => x.id === candidatoDeslocamento.membro_id)?.nome ?? candidatoDeslocamento.membro_id;
        escalasContador.set(candidatoDeslocamento.membro_id, candidatoDeslocamento.count - 1);
        planoCel.alocacoes.push({ membro_id: m.id, ministerio_id: f.ministerio_id });
        escalasContador.set(m.id, 1);
        planoCel.alertas.push(`ℹ ${m.nome} adicionado(a) por cobertura mínima (substituiu ${nomeDeslocado} que possui outras escalas no mês).`);
        todosAlertasGlobais.push(`ℹ "${planoCel.cel.titulo}" (${planoCel.cel.data}): ${m.nome} — cobertura mínima (deslocou ${nomeDeslocado}).`);
        celComCoberturaMinima.add(celKey(planoCel));
        coberto = true;
        break;
      }
    }
  }

  // ── 3. Validação final ──────────────────────────────────────────────────────
  const violacoesRemovidas = validarPlano(plano, (planoCel, aloc) => {
    const m = membrosEfetivos.find((x) => x.id === aloc.membro_id);
    const f = planoCel.cel.funcoes.find((x) => x.ministerio_id === aloc.ministerio_id);
    if (!m) return "sem_vinculo";
    if (!f) return "sem_vinculo";
    const ctx = contextoCelula(planoCel.cel, atribuicoesFora(planoCel), planoCel.alocacoes.filter((a) => a !== aloc));
    return elegivel(m, f, ctx);
  }, (planoCel, aloc, motivo) => {
    const nome = membrosEfetivos.find((x) => x.id === aloc.membro_id)?.nome ?? aloc.membro_id;
    const f = planoCel.cel.funcoes.find((x) => x.ministerio_id === aloc.ministerio_id);
    const msg = `⚠ "${planoCel.cel.titulo}" (${planoCel.cel.data}): ${nome} removido(a) de ${f?.ministerio_nome ?? "função"} pela validação final (${MOTIVO_INELEGIVEL_LABEL[motivo]}).`;
    planoCel.alertas.push(msg);
    todosAlertasGlobais.push(msg);
    escalasContador.set(aloc.membro_id, Math.max(0, (escalasContador.get(aloc.membro_id) ?? 1) - 1));
    if (f) {
      const alocadosAgora = planoCel.alocacoes.filter((a) => a.ministerio_id === f.ministerio_id).length;
      const existente = planoCel.funcoesVagas.find((v) => v.ministerio_nome === f.ministerio_nome);
      if (existente) existente.alocados = alocadosAgora;
      else planoCel.funcoesVagas.push({
        celebracao: planoCel.cel.titulo, data: planoCel.cel.data, ministerio_nome: f.ministerio_nome,
        solicitados: f.quantidade, alocados: alocadosAgora, motivo: `Removido pela validação final (${MOTIVO_INELEGIVEL_LABEL[motivo]})`,
      });
    }
  });
  for (const [id, n] of [...escalasContador]) if (n <= 0) escalasContador.delete(id);

  // ── Sumário ─────────────────────────────────────────────────────────────────
  const membroEscalas = escalasContador;
  const ACO = entrada.atuacaoAcolitoId, CER = entrada.atuacaoCerimoniarioId;
  const distribuicao: DistribuicaoMembro[] = membrosEfetivos
    .filter((m) => membroEscalas.has(m.id) || (membroOportunidades.get(m.id) ?? 0) > 0)
    .map((m) => {
      const atuacoes = membroAtuacoes[m.id] ?? [];
      const grupo: "acolito" | "cerimonario" | null =
        CER && atuacoes.includes(CER) ? "cerimonario" : ACO && atuacoes.includes(ACO) ? "acolito" : null;
      const op = membroOportunidades.get(m.id) ?? 0;
      const sc = membroEscalas.get(m.id) ?? 0;
      return { id: m.id, nome: m.nome, count: sc, oportunidades: op, taxa: op > 0 ? sc / op : 0, grupo };
    })
    .sort((a, b) => b.count - a.count);

  const membrosElegiveisSemEscala: MembroCobertura[] = distribuicao
    .filter((d) => d.count === 0 && d.oportunidades > 0)
    .map((d) => ({
      id: d.id, nome: d.nome, escalas: d.count, oportunidades: d.oportunidades, taxa: d.taxa,
      motivo_sem_escala: "Todas as vagas compatíveis estavam ocupadas por membros sem disponibilidade para deslocamento.",
    }));

  const membrosInelegiveis: MembroCobertura[] = membrosEfetivos
    .filter((m) => !membroEscalas.has(m.id) && (membroOportunidades.get(m.id) ?? 0) === 0)
    .map((m) => {
      if (m.suspenso) return { id: m.id, nome: m.nome, escalas: 0, oportunidades: 0, taxa: 0, motivo_sem_escala: "Suspenso pela regra de presença." };
      const temVinculo = preVisualizacao.some((cel) => cel.funcoes.some((f) => membroPara[m.id]?.includes(f.ministerio_id)));
      const todasIndisp = temVinculo && preVisualizacao
        .filter((cel) => cel.funcoes.some((f) => membroPara[m.id]?.includes(f.ministerio_id)))
        .every((cel) => {
          const diaSemana = new Date(cel.data + "T12:00:00").getDay();
          if (m.restricoes_dia_semana?.includes(diaSemana)) return true;
          const restr = [...naoPodeMissa(cel)].map((mid) => ({ membro_id: mid, data: cel.data }));
          return membroEstaBloqueado(m.id, cel.data, [...indisponibilidades, ...restr]);
        });
      const motivo = !temVinculo
        ? "Sem vínculo com nenhuma função presente no período."
        : todasIndisp
        ? "Indisponível ou com restrição em todas as celebrações compatíveis."
        : "Sem oportunidade válida no período.";
      return { id: m.id, nome: m.nome, escalas: 0, oportunidades: 0, taxa: 0, motivo_sem_escala: motivo };
    });

  const validos = plano.filter((p) => !p.semFuncoes);
  const totalFuncoes    = validos.reduce((s, p) => s + p.cel.funcoes.reduce((a, f) => a + f.quantidade, 0), 0);
  const funcoesVagasNum = validos.reduce((s, p) => s + p.funcoesVagas.reduce((a, f) => a + (f.solicitados - f.alocados), 0), 0);

  return {
    plano,
    sumario: {
      totalCelebracoes:       plano.length,
      celebracoesCompletas:   validos.filter((p) => p.funcoesVagas.length === 0).length,
      celebracoesIncompletas: validos.filter((p) => p.funcoesVagas.length > 0).length,
      celebracoesSemFuncoes:  plano.filter((p) => p.semFuncoes).length,
      totalFuncoes,
      funcoesPreenchidas:     totalFuncoes - funcoesVagasNum,
      funcoesVagas:           funcoesVagasNum,
      membrosEscalados:       membroEscalas.size,
      membrosElegiveisSemEscala,
      membrosInelegiveis,
      distribuicao,
      alertas:                todosAlertasGlobais,
      s2Ativo,
      violacoesRemovidas,
    },
  };
}

/**
 * Confere cada atribuição do plano com `avaliar`; remove as que violam uma
 * restrição obrigatória (chamando `aoRemover`) e devolve quantas removeu.
 * Percorre em ordem de data: em conflito entre duas atribuições, sai a posterior.
 */
export function validarPlano(
  plano: PlanoCelebracao[],
  avaliar: (planoCel: PlanoCelebracao, aloc: { membro_id: string; ministerio_id: string }) => MotivoInelegivel | null,
  aoRemover: (planoCel: PlanoCelebracao, aloc: { membro_id: string; ministerio_id: string }, motivo: MotivoInelegivel) => void,
): number {
  let removidas = 0;
  for (const planoCel of plano) {
    for (const aloc of [...planoCel.alocacoes]) {
      const motivo = avaliar(planoCel, aloc);
      if (!motivo) continue;
      planoCel.alocacoes = planoCel.alocacoes.filter((a) => a !== aloc);
      removidas++;
      aoRemover(planoCel, aloc, motivo);
    }
  }
  return removidas;
}
