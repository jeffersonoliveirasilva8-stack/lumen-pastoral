// @vitest-environment node
// Testes obrigatórios da correção do motor (04/12/2026): o plano completo do Assistente de
// Geração (distribuição + cobertura mínima + validação final) nunca viola regra obrigatória.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { describe, it, expect } from "vitest";
import {
  computarPlano,
  type CelebracaoPreview,
  type EntradaPlano,
  type FuncaoCelebracao,
  type IndispPlano,
  type MembroPlano,
  type SimulacaoResultado,
} from "./plano-geracao";
import { buscarTodasPaginas } from "../lib/supabase-paginacao";
import type { AssignmentHistoryEntry, FuncaoRestricao } from "../lib/escala-engine";

// ── Cenário base ──────────────────────────────────────────────────────────────

const ATU_CER = "atu-cerimoniario";
const ATU_ACO = "atu-acolito";
const LEITORES = "min-ce-leitores";
const PADRE = "min-ce-padre";
const MISSAL = "min-missal";
const NOMES: Record<string, string> = { [LEITORES]: "Ce. Leitores", [PADRE]: "Ce. Padre", [MISSAL]: "Missal" };
const EXIGE_CER = new Set([LEITORES, PADRE]);

const REGRAS = { impedir_repeticao_consecutiva: true, intervalo_minimo_dias: 4, limite_semanal: 2, distribuicao_masc_pct: 50 };

const membro = (id: string, extra: Partial<MembroPlano> = {}): MembroPlano => ({
  id, nome: id, score: 50, forcar_escalacao_solene: false, restricoes_dia_semana: [], sexo: "M",
  prioridade_escala: "nenhuma", ...extra,
});

const funcao = (min: string, quantidade = 1): FuncaoCelebracao => ({
  ministerio_id: min, ministerio_nome: NOMES[min], ministerio_cor: "#000", quantidade,
  atuacoes_exigidas: EXIGE_CER.has(min) ? [ATU_CER] : null,
});

const cel = (id: string, data: string, funcoes: FuncaoCelebracao[], extra: Partial<CelebracaoPreview> = {}): CelebracaoPreview => ({
  _id: id, titulo: id, data, hora_inicio: "20:00", local: null, tipo: "tipo_missa", tipo_missa_id: null,
  solene: false, tem_adoracao: false, tem_bispo: false, missaPadraoId: `mp-${id}`, funcoes, ...extra,
});

type Montagem = {
  membros: MembroPlano[];
  /** membro → ministérios com vínculo */
  vinculos: Record<string, string[]>;
  /** membro → atuações */
  atuacoes?: Record<string, string[]>;
  historico?: AssignmentHistoryEntry[];
  indisp?: IndispPlano[];
  restricoes?: FuncaoRestricao[];
  naoPodeMissa?: Record<string, string[]>;
  incompat?: { membro_a_id: string; membro_b_id: string }[];
  regras?: Record<string, unknown>;
};

function entrada(m: Montagem): EntradaPlano {
  const membroMinisterios: Record<string, string[]> = {};
  for (const [mid, mins] of Object.entries(m.vinculos)) for (const min of mins) (membroMinisterios[min] ??= []).push(mid);
  return {
    membros: m.membros,
    membroMinisterios,
    membroAtuacoes: m.atuacoes ?? {},
    assignmentHistory: m.historico ?? [],
    indisponibilidades: m.indisp ?? [],
    funcaoRestricoes: m.restricoes ?? [],
    membroMissaRestricoes: m.naoPodeMissa ?? {},
    incompatibilidades: m.incompat ?? [],
    preferenciaisSolene: [],
    missasPadrao: [],
    regrasEscala: m.regras ?? REGRAS,
    usaTochas: false,
  };
}

function somarDias(d: string, n: number) {
  const x = new Date(d + "T12:00:00");
  x.setDate(x.getDate() + n);
  return x.toISOString().slice(0, 10);
}

/**
 * Verificador INDEPENDENTE da regra central (não usa avaliarElegibilidade):
 * devolve a lista de violações de regras obrigatórias no plano.
 */
function violacoes(e: EntradaPlano, r: SimulacaoResultado): string[] {
  const erros: string[] = [];
  const porId = new Map(e.membros.map((m) => [m.id, m]));
  const datasPorMembro = new Map<string, string[]>();
  for (const h of e.assignmentHistory) if (h.date) (datasPorMembro.get(h.memberId) ?? datasPorMembro.set(h.memberId, []).get(h.memberId)!).push(h.date.slice(0, 10));
  const consecutivo = !!(e.regrasEscala as Record<string, unknown>)?.impedir_repeticao_consecutiva;
  const planoDatas = new Map<string, { data: string; cel: string }[]>();
  for (const p of r.plano) for (const a of p.alocacoes) (planoDatas.get(a.membro_id) ?? planoDatas.set(a.membro_id, []).get(a.membro_id)!).push({ data: p.cel.data, cel: p.cel._id });

  for (const p of r.plano) {
    const naCel = p.alocacoes.map((a) => a.membro_id);
    if (new Set(naCel).size !== naCel.length) erros.push(`${p.cel._id}: membro repetido na celebração`);
    for (const f of p.cel.funcoes) {
      const n = p.alocacoes.filter((a) => a.ministerio_id === f.ministerio_id).length;
      if (n > f.quantidade) erros.push(`${p.cel._id}: ${f.ministerio_nome} acima da quantidade`);
    }
    for (const a of p.alocacoes) {
      const m = porId.get(a.membro_id);
      const f = p.cel.funcoes.find((x) => x.ministerio_id === a.ministerio_id);
      const tag = `${p.cel._id}/${f?.ministerio_nome}/${a.membro_id}`;
      if (!m || !f) { erros.push(`${tag}: membro ou função inexistente`); continue; }
      const vinc = (e.membroMinisterios[f.ministerio_id] ?? []).includes(m.id)
        || e.funcaoRestricoes.some((x) => x.membro_id === m.id && x.ministerio_id === f.ministerio_id && x.tipo === "pode");
      if (!vinc) erros.push(`${tag}: sem vínculo`);
      if (e.funcaoRestricoes.some((x) => x.membro_id === m.id && x.ministerio_id === f.ministerio_id && x.tipo === "nao_pode")) erros.push(`${tag}: função proibida`);
      if (f.atuacoes_exigidas?.length && !f.atuacoes_exigidas.some((at) => (e.membroAtuacoes[m.id] ?? []).includes(at))) erros.push(`${tag}: sem atuação exigida`);
      if (m.suspenso) erros.push(`${tag}: suspenso`);
      if (e.indisponibilidades.some((i) => i.membro_id === m.id && !i.cancelada && (i.tipo === "intervalo" && i.data_fim ? p.cel.data >= i.data && p.cel.data <= i.data_fim : i.data === p.cel.data))) erros.push(`${tag}: indisponível`);
      if ((e.membroMissaRestricoes[p.cel.missaPadraoId] ?? []).includes(m.id)) erros.push(`${tag}: "não posso nesta missa"`);
      const outrasDoPlano = (planoDatas.get(m.id) ?? []).filter((x) => x.cel !== p.cel._id).map((x) => x.data);
      const todas = [...(datasPorMembro.get(m.id) ?? []), ...outrasDoPlano];
      if (todas.includes(p.cel.data)) erros.push(`${tag}: duas celebrações no mesmo dia`);
      if (consecutivo && (todas.includes(somarDias(p.cel.data, -1)) || todas.includes(somarDias(p.cel.data, 1)))) erros.push(`${tag}: dias seguidos`);
      for (const par of e.incompatibilidades) {
        const outro = par.membro_a_id === m.id ? par.membro_b_id : par.membro_b_id === m.id ? par.membro_a_id : null;
        if (outro && naCel.includes(outro)) erros.push(`${tag}: incompatível com ${outro}`);
      }
    }
  }
  return erros;
}

const escalados = (r: SimulacaoResultado) => r.plano.flatMap((p) => p.alocacoes.map((a) => ({ ...a, cel: p.cel._id, data: p.cel.data })));
const vagas = (r: SimulacaoResultado) => r.sumario.funcoesVagas;

function rodar(m: Montagem, cels: CelebracaoPreview[]) {
  const e = entrada(m);
  const r = computarPlano(e, cels);
  return { e, r, erros: violacoes(e, r) };
}

// ── 1. Histórico com mais de 1.000 linhas ─────────────────────────────────────

describe("1. histórico com mais de 1.000 registros", () => {
  it("lê as 1.500 linhas paginadas e respeita quem serviu ontem (linha 1.400)", async () => {
    const DATA = "2026-12-10";
    // 1.500 linhas de histórico antigo de outros membros; a de "ana" (ontem) é a 1.400ª.
    const linhas: (AssignmentHistoryEntry & { id: string })[] = Array.from({ length: 1500 }, (_, i) => ({
      id: `h${String(i).padStart(5, "0")}`, memberId: `outro-${i % 40}`, ministerioId: MISSAL, date: "2026-09-01",
    }));
    linhas[1399] = { id: linhas[1399].id, memberId: "ana", ministerioId: MISSAL, date: somarDias(DATA, -1) };
    const cliente = () => ({ range: async (a: number, b: number) => ({ data: linhas.slice(a, Math.min(b + 1, a + 1000)), error: null }) });

    const historico = await buscarTodasPaginas(cliente);
    expect(historico.length).toBe(1500);

    const base: Montagem = { membros: [membro("ana")], vinculos: { ana: [MISSAL] } };
    const celebracoes = [cel("c1", DATA, [funcao(MISSAL)])];

    const completo = rodar({ ...base, historico }, celebracoes);
    expect(escalados(completo.r)).toEqual([]);           // serviu ontem → não pode
    expect(completo.erros).toEqual([]);

    // Controle: com o histórico cortado em 1.000 (bug antigo) ela seria escalada.
    const cortado = rodar({ ...base, historico: historico.slice(0, 1000) }, celebracoes);
    expect(escalados(cortado.r).map((a) => a.membro_id)).toEqual(["ana"]);
  });
});

// ── 2. Suspenso nunca é escalado ──────────────────────────────────────────────

describe("2. suspenso nunca é atribuído", () => {
  it("vaga fica vazia mesmo sendo o único candidato (distribuição e cobertura mínima)", () => {
    const { r, erros } = rodar(
      { membros: [membro("sus", { suspenso: true })], vinculos: { sus: [MISSAL] } },
      [cel("c1", "2026-12-10", [funcao(MISSAL)]), cel("c2", "2026-12-14", [funcao(MISSAL)])],
    );
    expect(escalados(r)).toEqual([]);
    expect(vagas(r)).toBe(2);
    expect(erros).toEqual([]);
    expect(r.sumario.membrosInelegiveis.find((m) => m.id === "sus")?.motivo_sem_escala).toMatch(/Suspenso/);
  });

  it("suspensão criada no momento da geração (lista fresca) vale mesmo com histórico favorável", () => {
    // Matheus (caso real de 07/12): estava elegível no cache, foi suspenso ao clicar em Gerar.
    const membros = [membro("matheus", { suspenso: true }), membro("joao")];
    const { r, erros } = rodar(
      { membros, vinculos: { matheus: [LEITORES], joao: [LEITORES] }, atuacoes: { matheus: [ATU_CER], joao: [ATU_CER] } },
      [cel("c1", "2026-12-07", [funcao(LEITORES)]), cel("c2", "2026-12-12", [funcao(LEITORES)])],
    );
    expect(escalados(r).some((a) => a.membro_id === "matheus")).toBe(false);
    expect(erros).toEqual([]);
  });
});

// ── 3. Acólito em função exclusiva de cerimoniário ────────────────────────────

describe("3. acólito não entra em função que exige cerimoniário", () => {
  it("nem pela distribuição nem pela cobertura mínima", () => {
    const { r, erros } = rodar(
      { membros: [membro("acolito")], vinculos: { acolito: [LEITORES, MISSAL] }, atuacoes: { acolito: [ATU_ACO] } },
      [cel("c1", "2026-12-10", [funcao(LEITORES)])],
    );
    expect(escalados(r)).toEqual([]);
    expect(r.plano[0].funcoesVagas[0].motivo).toMatch(/atuação/i);
    expect(erros).toEqual([]);
  });
});

// ── 4. "Não posso nesta missa" ────────────────────────────────────────────────

describe('4. "não posso nesta missa"', () => {
  it("bloqueia a missa marcada e libera as demais", () => {
    const { r, erros } = rodar(
      { membros: [membro("ana")], vinculos: { ana: [MISSAL] }, naoPodeMissa: { "mp-6h": ["ana"] } },
      [
        cel("6h", "2026-12-10", [funcao(MISSAL)], { missaPadraoId: "mp-6h", hora_inicio: "06:00" }),
        cel("20h", "2026-12-14", [funcao(MISSAL)], { missaPadraoId: "mp-20h" }),
      ],
    );
    expect(escalados(r).map((a) => a.cel)).toEqual(["20h"]);
    expect(erros).toEqual([]);
  });
});

// ── 5. Indisponível na data ───────────────────────────────────────────────────

describe("5. indisponível na data", () => {
  it("dia e intervalo bloqueiam; indisponibilidade cancelada não", () => {
    const { r, erros } = rodar(
      {
        membros: [membro("dia"), membro("intervalo"), membro("cancelada")],
        vinculos: { dia: [MISSAL], intervalo: [MISSAL], cancelada: [MISSAL] },
        indisp: [
          { membro_id: "dia", data: "2026-12-10", tipo: "dia" },
          { membro_id: "intervalo", data: "2026-12-08", data_fim: "2026-12-12", tipo: "intervalo" },
          { membro_id: "cancelada", data: "2026-12-10", tipo: "dia", cancelada: true },
        ],
      },
      [cel("c1", "2026-12-10", [funcao(MISSAL, 3)])],
    );
    expect(escalados(r).map((a) => a.membro_id)).toEqual(["cancelada"]);
    expect(erros).toEqual([]);
  });
});

// ── 6. Já escalado no mesmo dia ───────────────────────────────────────────────

describe("6. já escalado no mesmo dia", () => {
  it("6h e 20h do mesmo dia ficam com pessoas diferentes", () => {
    const { r, erros } = rodar(
      { membros: [membro("a"), membro("b")], vinculos: { a: [MISSAL], b: [MISSAL] } },
      [
        cel("6h", "2026-12-10", [funcao(MISSAL)], { hora_inicio: "06:00" }),
        cel("20h", "2026-12-10", [funcao(MISSAL)]),
      ],
    );
    const ids = escalados(r).map((a) => a.membro_id);
    expect(ids.sort()).toEqual(["a", "b"]);
    expect(erros).toEqual([]);
  });

  it("escala já gravada no dia (histórico) impede outra no mesmo dia", () => {
    const { r, erros } = rodar(
      { membros: [membro("a")], vinculos: { a: [MISSAL] }, historico: [{ memberId: "a", ministerioId: MISSAL, date: "2026-12-10" }] },
      [cel("20h", "2026-12-10", [funcao(MISSAL)])],
    );
    expect(escalados(r)).toEqual([]);
    expect(erros).toEqual([]);
  });
});

// ── 7. Serviu no dia anterior ─────────────────────────────────────────────────

describe("7. serviu no dia anterior", () => {
  it("dentro do próprio lote: só uma de duas missas seguidas", () => {
    const { r, erros } = rodar(
      { membros: [membro("a")], vinculos: { a: [MISSAL] } },
      [cel("d1", "2026-12-10", [funcao(MISSAL)]), cel("d2", "2026-12-11", [funcao(MISSAL)])],
    );
    expect(escalados(r).length).toBe(1);
    expect(erros).toEqual([]);
  });

  it("escala futura já gravada no dia seguinte também bloqueia", () => {
    const { r, erros } = rodar(
      { membros: [membro("a")], vinculos: { a: [MISSAL] }, historico: [{ memberId: "a", ministerioId: MISSAL, date: "2026-12-11" }] },
      [cel("d1", "2026-12-10", [funcao(MISSAL)])],
    );
    expect(escalados(r)).toEqual([]);
    expect(erros).toEqual([]);
  });
});

// ── 8. Escassez de cerimoniários ──────────────────────────────────────────────

describe("8. escassez de cerimoniários", () => {
  it("o único cerimoniário disponível vai para Ce. Padre; Missal fica com outro", () => {
    // Por vínculo, Ce. Padre tem 6 candidatos e Missal 2 — mas 5 dos 6 são acólitos.
    const acolitos = ["ac1", "ac2", "ac3", "ac4", "ac5"];
    const vinculos: Record<string, string[]> = { cer: [PADRE, MISSAL], x: [MISSAL] };
    const atuacoes: Record<string, string[]> = { cer: [ATU_CER], x: [ATU_ACO] };
    for (const a of acolitos) { vinculos[a] = [PADRE]; atuacoes[a] = [ATU_ACO]; }
    const { r, erros } = rodar(
      { membros: [membro("cer", { score: 10 }), membro("x", { score: 90 }), ...acolitos.map((a) => membro(a))], vinculos, atuacoes },
      [cel("c1", "2026-12-10", [funcao(MISSAL), funcao(PADRE)])],
    );
    const porFuncao = Object.fromEntries(escalados(r).map((a) => [a.ministerio_id, a.membro_id]));
    expect(porFuncao).toEqual({ [PADRE]: "cer", [MISSAL]: "x" });
    expect(vagas(r)).toBe(0);
    expect(erros).toEqual([]);
  });
});

// ── 9. Celebrações simultâneas ────────────────────────────────────────────────

describe("9. celebrações simultâneas", () => {
  it("Matriz e Sagrada às 20h do mesmo dia nunca dividem a mesma pessoa", () => {
    const ids = ["a", "b", "c"];
    const { r, erros } = rodar(
      { membros: ids.map((i) => membro(i)), vinculos: Object.fromEntries(ids.map((i) => [i, [MISSAL]])) },
      [
        cel("matriz", "2026-12-09", [funcao(MISSAL, 2)], { local: "Matriz" }),
        cel("sagrada", "2026-12-09", [funcao(MISSAL, 2)], { local: "Sagrada Família" }),
      ],
    );
    const lista = escalados(r).map((a) => a.membro_id);
    expect(new Set(lista).size).toBe(lista.length); // ninguém duas vezes
    expect(lista.length).toBe(3);
    expect(vagas(r)).toBe(1);
    expect(erros).toEqual([]);
  });
});

// ── 10. Cobertura mínima sem violações ────────────────────────────────────────

describe("10. cobertura mínima sem violar restrições", () => {
  it("não usa vaga aberta inválida (serviu ontem) e desloca só quando válido", () => {
    // "novo" está sem escala no período, mas serviu em 09/12 (histórico): a vaga aberta de
    // 10/12 seria dia seguido, então a cobertura mínima não pode usá-la.
    const { r, erros } = rodar(
      {
        membros: [membro("novo"), membro("vet")],
        vinculos: { novo: [MISSAL], vet: [MISSAL] },
        historico: [{ memberId: "novo", ministerioId: MISSAL, date: "2026-12-09" }],
      },
      [cel("d10", "2026-12-10", [funcao(MISSAL, 2)])],
    );
    expect(escalados(r).map((a) => a.membro_id)).toEqual(["vet"]);
    expect(erros).toEqual([]);
  });

  it("deslocamento respeita a atuação exigida", () => {
    // "cer2" tem 2 escalas; "acolito" sem escala não pode tomar o lugar em Ce. Leitores.
    const { r, erros } = rodar(
      {
        membros: [membro("cer2"), membro("acolito")],
        vinculos: { cer2: [LEITORES], acolito: [LEITORES] },
        atuacoes: { cer2: [ATU_CER], acolito: [ATU_ACO] },
        regras: { ...REGRAS, intervalo_minimo_dias: 0 },
      },
      [cel("a", "2026-12-10", [funcao(LEITORES)]), cel("b", "2026-12-14", [funcao(LEITORES)])],
    );
    expect(escalados(r).every((a) => a.membro_id === "cer2")).toBe(true);
    expect(erros).toEqual([]);
  });

  it("sorteio de 200 cenários aleatórios: zero violações e nada removido pela validação final", () => {
    let seed = 20261204;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(arr: T[]) => arr[Math.floor(rnd() * arr.length)];
    let totalVagas = 0, totalAloc = 0;

    for (let rodada = 0; rodada < 200; rodada++) {
      const n = 4 + Math.floor(rnd() * 14);
      const membros: MembroPlano[] = [];
      const vinculos: Record<string, string[]> = {};
      const atuacoes: Record<string, string[]> = {};
      for (let i = 0; i < n; i++) {
        const id = `m${i}`;
        membros.push(membro(id, { suspenso: rnd() < 0.12, sexo: rnd() < 0.5 ? "M" : "F", score: Math.floor(rnd() * 100) }));
        vinculos[id] = [LEITORES, PADRE, MISSAL].filter(() => rnd() < 0.6);
        atuacoes[id] = [rnd() < 0.4 ? ATU_CER : ATU_ACO];
      }
      const cels: CelebracaoPreview[] = [];
      const inicio = "2026-12-07";
      for (let d = 0; d < 10; d++) {
        const data = somarDias(inicio, d);
        const qtd = 1 + Math.floor(rnd() * 3);
        for (let k = 0; k < qtd; k++) {
          cels.push(cel(`c${d}-${k}`, data, [funcao(LEITORES, 1 + Math.floor(rnd() * 2)), funcao(PADRE), funcao(MISSAL)].filter(() => rnd() < 0.8), {
            hora_inicio: k === 0 ? "06:00" : "20:00", missaPadraoId: `mp-${k}`,
          }));
        }
      }
      const indisp: IndispPlano[] = membros.filter(() => rnd() < 0.3).map((m) => ({
        membro_id: m.id, data: somarDias(inicio, Math.floor(rnd() * 10)), tipo: pick(["dia", "periodo", "intervalo"]),
        data_fim: somarDias(inicio, 3 + Math.floor(rnd() * 7)),
      }));
      const naoPodeMissa: Record<string, string[]> = { "mp-0": membros.filter(() => rnd() < 0.3).map((m) => m.id) };
      const historico: AssignmentHistoryEntry[] = membros.filter(() => rnd() < 0.4).map((m) => ({
        memberId: m.id, ministerioId: MISSAL, date: somarDias(inicio, Math.floor(rnd() * 12) - 2),
      }));
      const restricoes: FuncaoRestricao[] = membros.filter(() => rnd() < 0.15).map((m) => ({ membro_id: m.id, ministerio_id: pick([MISSAL, PADRE]), tipo: "nao_pode" }));
      const incompat = n > 3 && rnd() < 0.5 ? [{ membro_a_id: "m0", membro_b_id: "m1" }] : [];

      const { r, erros } = rodar({ membros, vinculos, atuacoes, indisp, naoPodeMissa, historico, restricoes, incompat }, cels);
      expect({ rodada, erros }).toEqual({ rodada, erros: [] });
      expect(r.sumario.violacoesRemovidas).toBe(0);
      totalVagas += vagas(r);
      totalAloc += escalados(r).length;
    }
    expect(totalAloc).toBeGreaterThan(0); // o sorteio de fato escala gente
    expect(totalVagas).toBeGreaterThanOrEqual(0);
  });
});

// ── Janela de 90 dias: escalas futuras não entram na nota ─────────────────────

describe("histórico futuro (janela de +90 dias)", () => {
  it("escalas futuras distantes não mudam nenhuma escolha (nota e equidade usam só o passado)", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const membros = ids.map((i, k) => membro(i, { score: 20 + k * 10, sexo: k % 2 ? "F" : "M" }));
    const vinculos = Object.fromEntries(ids.map((i) => [i, [MISSAL]]));
    const passado: AssignmentHistoryEntry[] = [
      { memberId: "a", ministerioId: MISSAL, date: "2026-11-20" },
      { memberId: "b", ministerioId: MISSAL, date: "2026-11-28" },
      { memberId: "c", ministerioId: MISSAL, date: "2026-12-01" },
    ];
    // Muitas escalas futuras (mês seguinte) para só alguns membros: se entrassem na nota,
    // a ordem de escolha mudaria.
    const futuro: AssignmentHistoryEntry[] = ["d", "e", "f"].flatMap((m) =>
      [0, 3, 6, 9].map((n) => ({ memberId: m, ministerioId: MISSAL, date: somarDias("2027-01-10", n) })));
    const cels = [0, 2, 4, 6, 8].map((n) => cel(`c${n}`, somarDias("2026-12-07", n), [funcao(MISSAL, 2)]));
    const sem = rodar({ membros, vinculos, historico: passado }, cels);
    const com = rodar({ membros, vinculos, historico: [...passado, ...futuro] }, cels);
    expect(escalados(com.r)).toEqual(escalados(sem.r));
    expect(com.erros).toEqual([]);
  });

  it("escala futura no dia seguinte continua bloqueando (regra obrigatória)", () => {
    const { r } = rodar(
      { membros: [membro("a"), membro("b")], vinculos: { a: [MISSAL], b: [MISSAL] },
        historico: [{ memberId: "a", ministerioId: MISSAL, date: "2026-12-11" }] },
      [cel("c", "2026-12-10", [funcao(MISSAL)])],
    );
    expect(escalados(r).map((x) => x.membro_id)).toEqual(["b"]);
  });
});
