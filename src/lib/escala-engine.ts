// Re-exporta o engine litúrgico completo
export * from "../biblioteca/escala-engine";

// ── Tipos de interface pública ────────────────────────────────────────────────

export type EscalaEvent = {
  titulo: string;
  data: string;
  tipo: string;
  observacoes?: string | null;
};

export type EscalaMinisterio = {
  id: string;
  nome: string;
  cor?: string;
};

export type EscalaMembroInput = {
  id: string;
  nome: string;
  email?: string | null;
  telefone?: string | null;
  score?: number;
  forcar_escalacao_solene?: boolean;
  restricoes_dia_semana?: number[];
  sexo?: "M" | "F" | null;
  atuacao_ids?: string[];
  prioridade_escala?: string;
  /** Taxa de presença nas convocações (0–1). Usada no scoring de solenidades. */
  taxa_presenca?: number;
  /** Formações com presença confirmada nos últimos 6 meses. Usada no scoring de solenidades. */
  formacao_participacoes?: number;
  /** Suspenso pela regra de presença: só é escalado em último recurso (vaga ficaria vazia). */
  suspenso?: boolean;
};

export type EscalaFuncaoPedido = {
  ministerio_id: string;
  quantidade: number;
  ministerio: EscalaMinisterio;
  atuacoes_exigidas?: string[];
  relevancia?: "normal" | "principal";
  duplicidade_permitida?: boolean;
  ordem_prioridade?: number;
};

export type EscalaAssignmentSuggestion = {
  ministerio_id: string;
  membro_id: string;
  motivo?: string;
};

export type AssignmentHistoryEntry = {
  memberId: string;
  ministerioId: string;
  date?: string | null;
  /** 'solene' | 'bispo' — preenchido pela trigger no DB. Permite rodízio exclusivo entre solenidades. */
  tipoEvento?: string | null;
  /** Escala de origem, quando conhecida — permite tirar do histórico só a própria escala ao reorganizá-la. */
  escalaId?: string | null;
};

export type FuncaoRestricao = {
  membro_id: string;
  ministerio_id: string;
  tipo: string; // "pode" | "nao_pode"
};

// ── Tipos internos ────────────────────────────────────────────────────────────

import {
  alocarMembros,
  ehMissaSolene,
  type MembroEngine,
  type IndisponibilidadeEngine,
  type FuncaoNecessaria,
  type ContextoEscala,
  type ConfigParoquia,
  type HistoricoRecente,
  type DetalheFuncao,
  type InsightFuncao,
  type PreferencialSolene,
  type OportunidadesMembro,
} from "../biblioteca/escala-engine";

export type { OportunidadesMembro };

type AllocOptions = {
  history?: AssignmentHistoryEntry[];
  existingAssignments?: { membro_id: string; ministerio_id: string }[];
  indisponibilidades?: IndisponibilidadeEngine[];
  restricoes?: FuncaoRestricao[];
  incompatibilidades?: { membro_a_id: string; membro_b_id: string }[];
  config?: ConfigParoquia;
  solene?: boolean;
  tem_adoracao?: boolean;
  tem_bispo?: boolean;
  paramentacao_obrigatoria?: boolean;
  preferenciaisSolene?: PreferencialSolene[];
  /** 'merito': prioriza score + taxa de presença (força modo solene_principal em todas as funções) */
  modo_selecao?: "equidade" | "merito";
  /** quando true, ignora indisponibilidades de data específica ao gerar (não recomendado por padrão) */
  ignorar_indisponibilidades?: boolean;
  /** Data de corte YYYY-MM-DD para rodízio de solenidades — solenidades anteriores são ignoradas */
  data_corte_rodizio?: string;
  debug?: boolean;
  /** Mapa de oportunidades S2 por ministerio_id → membro_id → dados. Construído via buildOportunidadesMap(). */
  oportunidadesMap?: Map<string, Map<string, OportunidadesMembro>>;
  /** Membros que marcaram "não posso" nesta missa (membro_missa_restricoes). Bloqueio obrigatório. */
  naoPodeMissa?: ReadonlySet<string>;
  /**
   * Missa Solene: membros com presença confirmada na última formação (buscarUltimaFormacao).
   * Só vale quando a celebração é solene; undefined = regra desligada (sem formação registrada).
   */
  aptosFormacaoSolene?: ReadonlySet<string>;
};

// ── Logging condicional ───────────────────────────────────────────────────────

function logDebug(msg: string, debug?: boolean) {
  if (debug === true) console.log(`[ESCALA-ENGINE] ${msg}`);
}

// ── _buildAndAllocate ─────────────────────────────────────────────────────────

function _buildAndAllocate(
  evento: EscalaEvent,
  funcoes: EscalaFuncaoPedido[],
  membros: EscalaMembroInput[],
  membroMinisterios: Record<string, string[]>,
  options?: AllocOptions,
) {
  const debug = options?.debug;

  logDebug(`Evento: ${evento.titulo} | Data: ${evento.data}`, debug);
  logDebug(`Funções: ${funcoes.length} | Membros: ${membros.length} | Ministérios mapeados: ${Object.keys(membroMinisterios).length}`, debug);

  // ── Validações de entrada ──────────────────────────────────────────────────
  if (membros.length === 0) {
    return {
      alocacoes: [], alertas: ["Nenhum membro ativo cadastrado no sistema."],
      detalhesPorFuncao: [], insights: [],
    };
  }
  if (funcoes.length === 0) {
    return {
      alocacoes: [], alertas: ["Nenhuma função definida para esta escala."],
      detalhesPorFuncao: [], insights: [],
    };
  }
  if (Object.keys(membroMinisterios).length === 0) {
    return {
      alocacoes: [],
      alertas: [
        "Nenhum membro possui vínculo com funções litúrgicas. " +
        "Acesse Membros → edite cada membro → seção Funções e marque as funções que ele exerce.",
      ],
      detalhesPorFuncao: [], insights: [],
    };
  }

  const existing = new Set((options?.existingAssignments ?? []).map((a) => a.membro_id));

  // ── Inverter mapa ministerio→membros para membro→ministerios ──────────────
  const membroParaMinisterios: Record<string, string[]> = {};
  for (const [minId, mids] of Object.entries(membroMinisterios)) {
    for (const mid of mids) {
      if (!membroParaMinisterios[mid]) membroParaMinisterios[mid] = [];
      membroParaMinisterios[mid].push(minId);
    }
  }

  logDebug(`Membros com vínculos: ${Object.keys(membroParaMinisterios).length} de ${membros.length}`, debug);

  // ── DIAGNÓSTICO: membros sem nenhum vínculo ────────────────────────────────
  if (debug) {
    const semVinculo = membros.filter((m) => !membroParaMinisterios[m.id] || membroParaMinisterios[m.id].length === 0);
    if (semVinculo.length > 0) {
      console.warn(`[ENGINE] ⚠ ${semVinculo.length} membros SEM nenhum vínculo em membro_ministerios:`,
        semVinculo.map((m) => `${m.nome} (${m.id})`));
    }
    console.log("[ENGINE] membroMinisterios (ministerio→membros):", membroMinisterios);
    console.log("[ENGINE] membroParaMinisterios (membro→ministerios):", membroParaMinisterios);
  }

  const restricoes = options?.restricoes ?? [];

  const membrosEngine: MembroEngine[] = membros
    .filter((m) => !existing.has(m.id))
    .map((m) => {
      const naoPodemIds = restricoes.filter((r) => r.membro_id === m.id && r.tipo === "nao_pode").map((r) => r.ministerio_id);
      const podemIds    = restricoes.filter((r) => r.membro_id === m.id && r.tipo === "pode").map((r) => r.ministerio_id);
      const base        = membroParaMinisterios[m.id] ?? [];
      const efetivo     = [...new Set([...base, ...podemIds])];
      return {
        id: m.id,
        nome: m.nome,
        score: m.score ?? 0,
        ativo: true,
        forcar_escalacao_solene: m.forcar_escalacao_solene ?? false,
        ministerio_ids: efetivo,
        restricoes_dia_semana: m.restricoes_dia_semana ?? [],
        funcoes_nao_pode_ids: naoPodemIds,
        sexo: (m.sexo === "M" || m.sexo === "F") ? m.sexo : null,
        atuacao_ids: m.atuacao_ids ?? [],
        prioridade_escala: m.prioridade_escala,
        taxa_presenca: m.taxa_presenca,
        formacao_participacoes: m.formacao_participacoes,
        suspenso: m.suspenso ?? false,
      };
    });

  const isMerito = options?.modo_selecao === "merito";

  const funcoesEngine: FuncaoNecessaria[] = funcoes.map((f) => ({
    ministerio_id:        f.ministerio_id,
    ministerio_nome:      f.ministerio.nome,
    quantidade:           f.quantidade,
    atuacoes_exigidas:    f.atuacoes_exigidas,
    // No modo mérito, todas as funções usam scoring por mérito (solene_principal)
    relevancia:           isMerito ? "principal" : f.relevancia,
    duplicidade_permitida: f.duplicidade_permitida,
    ordem_prioridade:     f.ordem_prioridade,
  }));

  const contexto: ContextoEscala = {
    data:                     evento.data,
    tipo:                     evento.tipo,
    // No modo mérito, força solene=true para ativar scoring por mérito em todas as funções
    solene:                   isMerito ? true : (options?.solene ?? false),
    tem_adoracao:             options?.tem_adoracao             ?? false,
    tem_bispo:                options?.tem_bispo                ?? false,
    paramentacao_obrigatoria: options?.paramentacao_obrigatoria ?? false,
    data_corte_rodizio:       options?.data_corte_rodizio,
  };

  const config: ConfigParoquia = options?.config ?? { usa_tochas: false };

  const historicoRecente: HistoricoRecente[] = (options?.history ?? [])
    .filter((h) => h.date != null)
    .map((h) => ({
      membro_id:    h.memberId,
      ministerio_id: h.ministerioId,
      data:         h.date!.slice(0, 10),
      tipo_evento:  h.tipoEvento ?? undefined,
    }));

  logDebug(`Histórico: ${historicoRecente.length} registros`, debug);

  // ── Bloqueia dupla escalação no mesmo dia em outra celebração ──────────────
  // Restrição obrigatória, separada das indisponibilidades: o toggle
  // "ignorar indisponibilidades" da escala NÃO libera dupla escalação no dia.
  const ocupadosNoDia = new Set(
    historicoRecente.filter((h) => h.data === evento.data).map((h) => h.membro_id),
  );

  const indisponibilidades: IndisponibilidadeEngine[] = [
    ...(options?.indisponibilidades ?? []).map((i) => ({
      membro_id: i.membro_id,
      data: i.data.slice(0, 10),
      tipo: i.tipo,
      hora_inicio: i.hora_inicio,
      hora_fim: i.hora_fim,
      data_fim: i.data_fim,
      cancelada: i.cancelada,
    })),
  ];

  logDebug(`Indisponibilidades: ${indisponibilidades.length} | ocupados no dia: ${ocupadosNoDia.size}`, debug);

  // ── DIAGNÓSTICO: candidatos por função ────────────────────────────────────
  if (debug) {
    console.group("[ENGINE] Candidatos por função (pré-alocação)");
    for (const f of funcoesEngine) {
      const comVinculo = membrosEngine.filter((m) => m.ministerio_ids.includes(f.ministerio_id));
      const nomes = comVinculo.map((m) => m.nome);
      if (comVinculo.length === 0) {
        console.warn(`  ❌ "${f.ministerio_nome}" (${f.ministerio_id}): 0 candidatos`);
        console.warn(`     ministerio_ids conhecidos:`, Object.keys(membroMinisterios));
      } else {
        console.log(`  ✓ "${f.ministerio_nome}": ${comVinculo.length} candidato(s):`, nomes);
      }
    }
    console.groupEnd();
  }

  const incompatMap = new Map<string, Set<string>>();
  for (const pair of options?.incompatibilidades ?? []) {
    if (!incompatMap.has(pair.membro_a_id)) incompatMap.set(pair.membro_a_id, new Set());
    if (!incompatMap.has(pair.membro_b_id)) incompatMap.set(pair.membro_b_id, new Set());
    incompatMap.get(pair.membro_a_id)!.add(pair.membro_b_id);
    incompatMap.get(pair.membro_b_id)!.add(pair.membro_a_id);
  }

  const resultado = alocarMembros(
    funcoesEngine, membrosEngine, indisponibilidades, contexto,
    historicoRecente, config, options?.preferenciaisSolene ?? [], incompatMap,
    options?.ignorar_indisponibilidades ?? false,
    options?.oportunidadesMap,
    {
      ocupadosNoDia,
      naoPodeMissa: options?.naoPodeMissa,
      // Critério de formação só nas solenes DE FATO (o modo mérito força contexto.solene=true).
      aptosSolene: ehMissaSolene(evento.tipo, options?.solene ?? false, options?.tem_bispo ?? false)
        ? options?.aptosFormacaoSolene
        : undefined,
    },
  );

  if (debug) {
    logDebug(`Resultado: ${resultado.alocacoes.length} alocações | ${resultado.alertas.length} alertas`, debug);
    resultado.alertas.forEach((a) => logDebug(`  ${a}`, debug));
    resultado.detalhesPorFuncao.forEach((d) =>
      logDebug(`  ${d.ministerio_nome}: ${d.alocados}/${d.solicitados}${d.motivo_vazio ? ` — ${d.motivo_vazio}` : ""}`, debug),
    );
  }

  return resultado;
}

// ── generateEscalaAssignments ─────────────────────────────────────────────────

export function generateEscalaAssignments(
  evento: EscalaEvent,
  funcoes: EscalaFuncaoPedido[],
  membros: EscalaMembroInput[],
  membroMinisterios: Record<string, string[]>,
  options?: AllocOptions,
): EscalaAssignmentSuggestion[] {
  const r = _buildAndAllocate(evento, funcoes, membros, membroMinisterios, options);
  return r.alocacoes.map((a) => ({ ministerio_id: a.ministerio_id, membro_id: a.membro_id }));
}

// ── generateEscalaWithAlertas ─────────────────────────────────────────────────

export type ResultadoCompleto = {
  sugestoes: EscalaAssignmentSuggestion[];
  alertas: string[];
  detalhesPorFuncao: DetalheFuncao[];
  insights: InsightFuncao[];
};

export function generateEscalaWithAlertas(
  evento: EscalaEvent,
  funcoes: EscalaFuncaoPedido[],
  membros: EscalaMembroInput[],
  membroMinisterios: Record<string, string[]>,
  options?: AllocOptions,
): ResultadoCompleto {
  const r = _buildAndAllocate(evento, funcoes, membros, membroMinisterios, options);
  return {
    sugestoes: r.alocacoes.map((a) => ({ ministerio_id: a.ministerio_id, membro_id: a.membro_id, motivo: a.motivo })),
    alertas:          r.alertas,
    detalhesPorFuncao: r.detalhesPorFuncao,
    insights:         r.insights,
  };
}

// ── buildOportunidadesMap ─────────────────────────────────────────────────────
// Chama a RPC get_oportunidades_por_membro uma vez por ministerio_id e monta
// o mapa usado pelo motor S2. Em caso de erro, retorna undefined (fallback ao
// comportamento anterior, sem bloquear a alocação).

type SupabaseLike = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

export async function buildOportunidadesMap(
  supabase: SupabaseLike,
  paroquia_id: string,
  ministerio_ids: string[],
  janela_semanas = 12,
): Promise<Map<string, Map<string, OportunidadesMembro>> | undefined> {
  const unicos = [...new Set(ministerio_ids)].filter(Boolean);
  if (unicos.length === 0 || !paroquia_id) return undefined;

  const resultado = new Map<string, Map<string, OportunidadesMembro>>();

  try {
    await Promise.all(
      unicos.map(async (ministerio_id) => {
        const { data, error } = await supabase.rpc("get_oportunidades_por_membro", {
          p_paroquia_id:    paroquia_id,
          p_ministerio_id:  ministerio_id,
          p_janela_semanas: janela_semanas,
        });
        if (error || !Array.isArray(data)) return;

        const slice = new Map<string, OportunidadesMembro>();
        for (const row of data as Array<{ membro_id: string; oportunidades: number; escalas_recebidas: number }>) {
          slice.set(row.membro_id, {
            oportunidades:     Number(row.oportunidades),
            escalas_recebidas: Number(row.escalas_recebidas),
          });
        }
        resultado.set(ministerio_id, slice);
      }),
    );
  } catch {
    return undefined;
  }

  return resultado.size > 0 ? resultado : undefined;
}
