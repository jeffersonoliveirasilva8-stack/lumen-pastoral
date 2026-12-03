/**
 * Consultas extraordinárias de disponibilidade (migration 246).
 *
 * Ferramenta pontual de levantamento. Não toca em escalas, missas padrão nem
 * disponibilidades permanentes: este módulo só monta datas, interpreta o
 * status e resume as respostas para o painel da coordenação.
 */

export type StatusConsulta = "rascunho" | "aberta" | "encerrada";
export type StatusExibicao =
  "rascunho" | "aberta" | "prazo_encerrado" | "encerrada";

export const DIA_SEMANA_CURTO = [
  "Dom",
  "Seg",
  "Ter",
  "Qua",
  "Qui",
  "Sex",
  "Sáb",
];
export const DIA_SEMANA_LONGO = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

const MAX_DATAS = 62;

function parseUTC(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
function formatUTC(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Dia da semana (0=Dom) de uma data YYYY-MM-DD, sem depender do fuso local. */
export function diaDaSemana(iso: string): number {
  return new Date(parseUTC(iso)).getUTCDay();
}

/** "2026-12-07" → "07/12" */
export function dataCurta(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${d}/${m}`;
}

/**
 * Consulta recorrente (sem data final, migration 248): as "datas" são a semana
 * de referência 01/01/2001 (segunda) a 07/01/2001 (domingo); cada uma
 * representa um dia da semana que se repete.
 */
export function ehDiaSemanaReferencia(iso: string): boolean {
  return /^2001-01-0[1-7]$/.test(iso);
}

/** Dias da semana (0=Dom..6=Sáb) → datas de referência ordenadas (seg..dom). */
export function datasRecorrentes(diasSemana: number[]): string[] {
  return [...new Set(diasSemana)]
    .map((d) => (d === 0 ? 7 : d))
    .sort((a, b) => a - b)
    .map((n) => `2001-01-0${n}`);
}

/** "2026-12-07" → "Seg 07/12"; dia de referência recorrente → "Segunda-feira" */
export function dataComDia(iso: string): string {
  if (ehDiaSemanaReferencia(iso)) return DIA_SEMANA_LONGO[diaDaSemana(iso)];
  return `${DIA_SEMANA_CURTO[diaDaSemana(iso)]} ${dataCurta(iso)}`;
}

export type EntradaDatas = {
  /** Período (inclusive). Opcional: dá para usar só datas avulsas. */
  inicio?: string;
  fim?: string;
  /** Dias da semana (0=Dom..6=Sáb) que valem dentro do período. */
  diasSemana: number[];
  /** Datas avulsas, fora do período ou não. */
  extras: string[];
  /** Datas a retirar (do período ou das avulsas). */
  excluidas: string[];
};

/**
 * Resolve período + dias da semana + datas avulsas − exclusões numa lista
 * ordenada de datas únicas. É a lista que vai para o banco.
 */
export function expandirDatas(e: EntradaDatas): string[] {
  const set = new Set<string>();
  if (e.inicio && e.fim && e.fim >= e.inicio && e.diasSemana.length > 0) {
    const fimMs = parseUTC(e.fim);
    // limite de segurança: nunca percorre mais que ~2 anos
    for (
      let t = parseUTC(e.inicio), i = 0;
      t <= fimMs && i < 740;
      t += 86_400_000, i++
    ) {
      if (e.diasSemana.includes(new Date(t).getUTCDay())) set.add(formatUTC(t));
    }
  }
  for (const x of e.extras) if (/^\d{4}-\d{2}-\d{2}$/.test(x)) set.add(x);
  for (const x of e.excluidas) set.delete(x);
  return [...set].sort();
}

export const LIMITE_DATAS = MAX_DATAS;

export type ConsultaBasica = {
  status: StatusConsulta;
  prazo_resposta: string;
};

/** Status mostrado na tela: "aberta" com prazo vencido vira "prazo_encerrado". */
export function statusExibicao(
  c: ConsultaBasica,
  agora: Date = new Date(),
): StatusExibicao {
  if (
    c.status === "aberta" &&
    new Date(c.prazo_resposta).getTime() < agora.getTime()
  )
    return "prazo_encerrado";
  return c.status;
}

export const ROTULO_STATUS: Record<StatusExibicao, string> = {
  rascunho: "Rascunho",
  aberta: "Aberta",
  prazo_encerrado: "Prazo encerrado",
  encerrada: "Encerrada",
};

/** Normaliza para busca sem acento ("Atílio" → "atilio"). */
export function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Tipo de missa sugerido para o Padre Atilio (só conveniência de preenchimento). */
export function sugerirTipoMissaAtilio<T extends { id: string; nome: string }>(
  tipos: T[],
): T | undefined {
  return tipos.find((t) => semAcento(t.nome).includes("atilio"));
}

// ── Painel da coordenação ────────────────────────────────────────────────────

export type PainelDestinatario = {
  membro_id: string;
  nome: string;
  ministerio_ids: string[];
  respondido_em: string | null;
  observacao: string | null;
};
export type PainelResposta = {
  membro_id: string;
  data: string;
  ministerio_id: string;
  disponivel: boolean;
};

export type CelulaPainel = {
  sim: PainelDestinatario[];
  nao: PainelDestinatario[];
  semResposta: PainelDestinatario[];
};

/**
 * Para cada data × função: quem pode, quem não pode e quem ainda não
 * respondeu (entre os destinatários que exercem aquela função).
 */
export function montarMatriz(
  datas: string[],
  ministerioIds: string[],
  destinatarios: PainelDestinatario[],
  respostas: PainelResposta[],
): Record<string, Record<string, CelulaPainel>> {
  const porChave = new Map<string, boolean>();
  for (const r of respostas)
    porChave.set(`${r.membro_id}|${r.data}|${r.ministerio_id}`, r.disponivel);

  const out: Record<string, Record<string, CelulaPainel>> = {};
  for (const data of datas) {
    out[data] = {};
    for (const mid of ministerioIds) {
      const cel: CelulaPainel = { sim: [], nao: [], semResposta: [] };
      for (const d of destinatarios) {
        if (!d.ministerio_ids.includes(mid)) continue;
        const v = porChave.get(`${d.membro_id}|${data}|${mid}`);
        if (v === true) cel.sim.push(d);
        else if (v === false) cel.nao.push(d);
        else cel.semResposta.push(d);
      }
      out[data][mid] = cel;
    }
  }
  return out;
}

export type LinhaCsv = (string | number)[];

/** Linhas do CSV: uma por data × função × membro. */
export function linhasCsv(
  datas: string[],
  funcoes: { ministerio_id: string; nome: string }[],
  matriz: Record<string, Record<string, CelulaPainel>>,
): LinhaCsv[] {
  const linhas: LinhaCsv[] = [["Data", "Dia", "Função", "Membro", "Resposta"]];
  for (const data of datas) {
    for (const f of funcoes) {
      const c = matriz[data]?.[f.ministerio_id];
      if (!c) continue;
      const add = (lista: PainelDestinatario[], rot: string) =>
        lista.forEach((m) =>
          linhas.push([
            ehDiaSemanaReferencia(data)
              ? "toda semana"
              : data.split("-").reverse().join("/"),
            DIA_SEMANA_LONGO[diaDaSemana(data)],
            f.nome,
            m.nome,
            rot,
          ]),
        );
      add(c.sim, "Pode");
      add(c.nao, "Não pode");
      add(c.semResposta, "Sem resposta");
    }
  }
  return linhas;
}
