// ═══════════════════════════════════════════════════════════════════════════════
// Validação das operações MANUAIS de escala (incluir, substituir, aplicar sugestões,
// salvar rascunho, mudar data/horário da escala).
//
// Usa a mesma regra central do motor (avaliarElegibilidade) com dados lidos do banco
// no momento da gravação — inclusive as suspensões, nunca o cache da tela.
// Permissões já existentes continuam valendo:
//   • escala com "ignorar indisponibilidades" ligado → indisponibilidade e "não posso
//     nesta missa" não bloqueiam (decisão da coordenação para aquela escala);
//   • paróquia com regras_escala.permitir_duplicidade = true → outra celebração no
//     mesmo dia não bloqueia (mesmo critério da RPC verificar_membro_ja_escalado).
// ═══════════════════════════════════════════════════════════════════════════════

import {
  avaliarElegibilidade,
  montarMapaIncompat,
  type IndisponibilidadeElegibilidade,
  type MembroElegibilidade,
  type MotivoInelegivel,
} from "./elegibilidade-escala";
import { buscarDecisoesPresenca } from "./fase6c-geracao";
import { filtrarElegiveis, type DecisaoPresenca } from "./elegibilidade-presenca";
import { ehMissaSolene } from "./escala-engine";
import { buscarUltimaFormacao } from "./formacao-solene";

export type AtribuicaoManual = { membro_id: string; ministerio_id: string };

export type FuncaoDaEscala = {
  ministerio_id: string;
  atuacoes_exigidas?: string[] | null;
  /** Configuração da função (ministerios.duplicidade_permitida): aceita o mesmo membro em outra função da missa. */
  duplicidade_permitida?: boolean | null;
};

export type DadosValidacaoManual = {
  escala: { id: string; data: string; ignorarIndisponibilidades: boolean };
  /** Membros envolvidos (com vínculos, restrições de função, atuações e suspensão atual). */
  membros: MembroElegibilidade[];
  nomes: Record<string, string>;
  nomesFuncoes: Record<string, string>;
  funcoes: FuncaoDaEscala[];
  indisponibilidades: IndisponibilidadeElegibilidade[];
  /** "Não posso" nas Missas Padrão que correspondem a esta escala. */
  naoPodeMissa: ReadonlySet<string>;
  /** Atribuições ativas em OUTRAS escalas entre o dia anterior e o seguinte. */
  outrasEscalas: { membro_id: string; data: string; escala_id: string }[];
  impedirRepeticaoConsecutiva: boolean;
  permitirDuplicidade: boolean;
  incompatibilidades: { membro_a_id: string; membro_b_id: string }[];
  /** Missa Solene: presentes confirmados na última formação. undefined = escala não solene ou sem formação registrada. */
  aptosSolene?: ReadonlySet<string>;
};

export type ProblemaAtribuicao = AtribuicaoManual & {
  motivo: MotivoInelegivel | "funcao_ausente" | "membro_inativo";
  texto: string;
};

const TEXTO_MOTIVO: Record<ProblemaAtribuicao["motivo"], string> = {
  sem_vinculo:      "não tem vínculo com a função",
  funcao_nao_pode:  "tem restrição \"não pode\" nesta função",
  atuacao:          "não tem a atuação exigida pela função",
  indisponivel:     "está indisponível na data",
  nao_pode_missa:   "marcou \"não posso\" nesta missa",
  suspenso:         "está suspenso(a) pela regra de presença",
  sem_formacao:     "não teve presença confirmada na última formação (exigida na Missa Solene)",
  ja_na_celebracao: "já ocupa outra função nesta celebração",
  mesmo_dia:        "já está escalado(a) em outra celebração no mesmo dia",
  dia_adjacente:    "serve no dia anterior ou no seguinte",
  incompativel:     "é incompatível com alguém já escalado nesta celebração",
  funcao_ausente:   "a função não existe nesta escala",
  membro_inativo:   "não está ativo(a)",
};

function somarDias(data: string, dias: number): string {
  const d = new Date(data + "T12:00:00");
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Avalia as atribuições `novas` considerando `finais` como o conjunto completo de
 * atribuições ativas da escala depois da operação (usado para "já na celebração" e
 * incompatibilidades). Atribuições que já existiam e não estão em `novas` não são revistas.
 */
export function avaliarAtribuicoesManuais(
  dados: DadosValidacaoManual,
  finais: AtribuicaoManual[],
  novas: AtribuicaoManual[],
): ProblemaAtribuicao[] {
  const porId = new Map(dados.membros.map((m) => [m.id, m]));
  const ontem = somarDias(dados.escala.data, -1), amanha = somarDias(dados.escala.data, 1);
  const ocupados = new Set<string>(), adjacentes = new Set<string>();
  for (const o of dados.outrasEscalas) {
    if (o.escala_id === dados.escala.id) continue;
    if (o.data === dados.escala.data) ocupados.add(o.membro_id);
    else if (o.data === ontem || o.data === amanha) adjacentes.add(o.membro_id);
  }
  const incompat = montarMapaIncompat(dados.incompatibilidades);
  const problemas: ProblemaAtribuicao[] = [];

  for (const nova of novas) {
    const registrar = (motivo: ProblemaAtribuicao["motivo"]) => problemas.push({
      ...nova, motivo,
      texto: `${dados.nomes[nova.membro_id] ?? "Membro"} em ${dados.nomesFuncoes[nova.ministerio_id] ?? "função"}: ${TEXTO_MOTIVO[motivo]}`,
    });
    const funcao = dados.funcoes.find((f) => f.ministerio_id === nova.ministerio_id);
    if (!funcao) { registrar("funcao_ausente"); continue; }
    const membro = porId.get(nova.membro_id);
    if (!membro) { registrar("membro_inativo"); continue; }
    // Quem mais estará nesta celebração (todas as outras linhas do conjunto final).
    let removida = false;
    const outrosNaCel = finais.filter((a) => {
      if (!removida && a.membro_id === nova.membro_id && a.ministerio_id === nova.ministerio_id) { removida = true; return false; }
      return true;
    }).map((a) => a.membro_id);
    const motivo = avaliarElegibilidade(membro, funcao, {
      data:                      dados.escala.data,
      indisponibilidades:        dados.indisponibilidades,
      naoPodeMissa:              dados.naoPodeMissa,
      ocupadosNoDia:             dados.permitirDuplicidade ? undefined : ocupados,
      diasAdjacentes:            dados.impedirRepeticaoConsecutiva ? adjacentes : undefined,
      jaNaCelebracao:            new Set(outrosNaCel),
      incompat,
      ignorarIndisponibilidades: dados.escala.ignorarIndisponibilidades,
      duplicidadePermitida:      !!funcao.duplicidade_permitida,
      aptosSolene:               dados.aptosSolene,
    });
    if (motivo) registrar(motivo);
  }
  return problemas;
}

export function mensagemProblemas(problemas: ProblemaAtribuicao[]): string {
  const linhas = problemas.map((p) => `• ${p.texto}`);
  return `Atribuição bloqueada pelas regras obrigatórias da escala:\n${linhas.join("\n")}`;
}

// ── Carregamento (dados frescos do banco) ─────────────────────────────────────

type Resp<T> = { data: T[] | null; error: { message: string } | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cliente = any;

async function ler<T>(promessa: PromiseLike<Resp<T>>, contexto: string): Promise<T[]> {
  const { data, error } = await promessa;
  if (error) throw new Error(`Validação da escala — ${contexto}: ${error.message}`);
  return data ?? [];
}

export type EscalaParaValidar = {
  id: string;
  data: string;
  hora_inicio: string | null;
  ignorar_indisponibilidades?: boolean | null;
};

/** Lê do banco tudo o que a regra central precisa para estes membros nesta escala. */
export async function carregarDadosValidacaoManual(
  client: Cliente,
  paroquiaId: string,
  escala: EscalaParaValidar,
  membroIds: string[],
): Promise<DadosValidacaoManual> {
  const ids = [...new Set(membroIds)];
  const data = escala.data.slice(0, 10);
  const dow = new Date(data + "T12:00:00").getDay();
  const hora = (escala.hora_inicio ?? "").slice(0, 5);

  const [escalaRow] = await ler<{ tipo: string | null; solene: boolean | null; tem_bispo: boolean | null }>(
    client.from("escalas").select("tipo, solene, tem_bispo").eq("id", escala.id), "escala");
  const solene = !!escalaRow && ehMissaSolene(escalaRow.tipo ?? "", !!escalaRow.solene, !!escalaRow.tem_bispo);
  const ultimaFormacao = solene ? await buscarUltimaFormacao(client, paroquiaId) : null;

  const [membros, vinculos, restricoes, atuacoes, funcoes, ministerios, indisp, outras, paroquia, missas, incA, incB, decisoes] = await Promise.all([
    ler<{ id: string; nome: string }>(client.from("membros").select("id, nome").in("id", ids).eq("ativo", true), "membros"),
    ler<{ membro_id: string; ministerio_id: string }>(client.from("membro_ministerios").select("membro_id, ministerio_id").in("membro_id", ids), "vínculos"),
    ler<{ membro_id: string; ministerio_id: string; tipo: string }>(client.from("membro_funcao_restricoes").select("membro_id, ministerio_id, tipo").in("membro_id", ids), "restrições de função"),
    ler<{ membro_id: string; atuacao_id: string }>(client.from("membro_atuacoes").select("membro_id, atuacao_id").in("membro_id", ids), "atuações"),
    ler<FuncaoDaEscala>(client.from("escala_funcoes").select("ministerio_id, atuacoes_exigidas").eq("escala_id", escala.id), "funções da escala"),
    ler<{ id: string; nome: string; duplicidade_permitida: boolean | null }>(client.from("ministerios").select("id, nome, duplicidade_permitida").eq("paroquia_id", paroquiaId), "funções"),
    ler<IndisponibilidadeElegibilidade>(client.from("indisponibilidades").select("membro_id, data, tipo, data_fim, cancelada").in("membro_id", ids)
      .lte("data", data).or("cancelada.is.null,cancelada.eq.false"), "indisponibilidades"),
    ler<{ membro_id: string; escala_id: string; escalas: { data: string } }>(client.from("escala_membros")
      .select("membro_id, escala_id, escalas!inner(data, paroquia_id)")
      .in("membro_id", ids).eq("ativo", true)
      .in("status", ["pendente", "confirmado", "presente", "atrasado", "justificou"])
      .eq("escalas.paroquia_id", paroquiaId)
      .gte("escalas.data", somarDias(data, -1)).lte("escalas.data", somarDias(data, 1)), "outras escalas"),
    ler<{ regras_escala: Record<string, unknown> | null }>(client.from("paroquias").select("regras_escala").eq("id", paroquiaId), "regras da paróquia"),
    ler<{ id: string; dia_semana: number; hora_inicio: string | null }>(client.from("missas_padrao").select("id, dia_semana, hora_inicio").eq("paroquia_id", paroquiaId).eq("ativo", true), "Missas Padrão"),
    ler<{ membro_a_id: string; membro_b_id: string }>(client.from("membro_incompatibilidades").select("membro_a_id, membro_b_id").eq("paroquia_id", paroquiaId).in("membro_a_id", ids), "incompatibilidades"),
    ler<{ membro_a_id: string; membro_b_id: string }>(client.from("membro_incompatibilidades").select("membro_a_id, membro_b_id").eq("paroquia_id", paroquiaId).in("membro_b_id", ids), "incompatibilidades"),
    buscarDecisoesPresenca(client, paroquiaId),
  ]);

  // Mesma correspondência escala ↔ Missa Padrão usada na tela da escala (dia da semana + hora).
  const missasDaEscala = missas.filter((mp) => mp.dia_semana === dow && (!hora || !mp.hora_inicio || mp.hora_inicio.slice(0, 5) === hora)).map((mp) => mp.id);
  const naoPode = missasDaEscala.length === 0 ? [] : await ler<{ membro_id: string }>(
    client.from("membro_missa_restricoes").select("membro_id").in("membro_id", ids).in("missa_padrao_id", missasDaEscala),
    "restrições por missa",
  );

  const { idsSuspensos } = filtrarElegiveis(membros, decisoes as DecisaoPresenca[]);
  const regras = paroquia[0]?.regras_escala ?? {};
  const membrosEleg: MembroElegibilidade[] = membros.map((m) => ({
    id: m.id,
    ministerio_ids: [...new Set([
      ...vinculos.filter((v) => v.membro_id === m.id).map((v) => v.ministerio_id),
      ...restricoes.filter((r) => r.membro_id === m.id && r.tipo === "pode").map((r) => r.ministerio_id),
    ])],
    funcoes_nao_pode_ids: restricoes.filter((r) => r.membro_id === m.id && r.tipo === "nao_pode").map((r) => r.ministerio_id),
    atuacao_ids: atuacoes.filter((a) => a.membro_id === m.id).map((a) => a.atuacao_id),
    suspenso: idsSuspensos.has(m.id),
  }));

  return {
    escala: { id: escala.id, data, ignorarIndisponibilidades: !!escala.ignorar_indisponibilidades },
    membros: membrosEleg,
    nomes: Object.fromEntries(membros.map((m) => [m.id, m.nome])),
    nomesFuncoes: Object.fromEntries(ministerios.map((m) => [m.id, m.nome])),
    funcoes: funcoes.map((f) => ({ ...f, duplicidade_permitida: ministerios.find((m) => m.id === f.ministerio_id)?.duplicidade_permitida ?? false })),
    indisponibilidades: indisp,
    naoPodeMissa: new Set(naoPode.map((r) => r.membro_id)),
    outrasEscalas: outras.filter((o) => o.escalas?.data).map((o) => ({ membro_id: o.membro_id, escala_id: o.escala_id, data: o.escalas.data.slice(0, 10) })),
    impedirRepeticaoConsecutiva: !!regras.impedir_repeticao_consecutiva,
    permitirDuplicidade: !!regras.permitir_duplicidade,
    incompatibilidades: [...incA, ...incB],
    aptosSolene: ultimaFormacao ? new Set(ultimaFormacao.presentes) : undefined,
  };
}

export type OpcoesGarantia = {
  /** Linhas de escala_membros (id) que a operação desativa (ex.: quem está sendo substituído). */
  removerIds?: string[];
  /** A operação regrava a escala inteira com `novas` (salvar rascunho). */
  substituirTudo?: boolean;
  /** Revalida todas as atribuições ativas (mudança de data/horário/"ignorar indisponibilidades"). */
  revalidarExistentes?: boolean;
};

/**
 * Lê os dados frescos (inclusive as atribuições ativas da escala e as suspensões) e lança
 * erro com a lista de problemas se alguma atribuição violar uma regra obrigatória.
 * Chame antes de gravar em escala_membros.
 */
export async function garantirAtribuicoesValidas(
  client: Cliente,
  paroquiaId: string,
  escala: EscalaParaValidar,
  novas: AtribuicaoManual[],
  opcoes: OpcoesGarantia = {},
): Promise<void> {
  const atuais = await ler<{ id: string; membro_id: string; ministerio_id: string }>(
    client.from("escala_membros").select("id, membro_id, ministerio_id").eq("escala_id", escala.id).eq("ativo", true),
    "atribuições atuais",
  );
  const chave = (a: AtribuicaoManual) => `${a.membro_id}|${a.ministerio_id}`;
  const remover = new Set(opcoes.removerIds ?? []);
  const mantidas = opcoes.substituirTudo ? [] : atuais.filter((a) => !remover.has(a.id));
  const jaAtivas = new Set(atuais.map(chave));
  const finais: AtribuicaoManual[] = [...mantidas, ...novas.filter((n) => !mantidas.some((m) => chave(m) === chave(n)))];
  const avaliar = opcoes.revalidarExistentes
    ? finais
    : novas.filter((n) => !jaAtivas.has(chave(n)) || remover.size > 0 && atuais.some((a) => remover.has(a.id) && chave(a) === chave(n)));
  if (avaliar.length === 0) return;
  const dados = await carregarDadosValidacaoManual(client, paroquiaId, escala, finais.map((a) => a.membro_id));
  const problemas = avaliarAtribuicoesManuais(dados, finais, avaliar);
  if (problemas.length > 0) throw new Error(mensagemProblemas(problemas));
}
