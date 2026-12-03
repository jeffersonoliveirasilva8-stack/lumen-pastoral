// Testes — avisos de WhatsApp para a coordenação pelo fluxo central
//
//   CW-1  só coordenador/vice/administrador ativos da paróquia recebem
//   CW-2  sem opt-in, sem telefone, telefone inválido ou conta não ativada → não recebem
//   CW-3  mesmo telefone em dois cadastros → uma mensagem só
//   CW-4  autor do evento (ex.: coordenador que pediu substituição) não recebe
//   CW-5  cada envio é registrado em whatsapp_sends (status sent, telefone só em hash)
//   CW-6  repetir o mesmo evento não reenvia (dedup do gate _pode_enviar_whatsapp)
//   CW-7  falha do provider → whatsapp_sends 'failed' e contada em falhas
//   CW-8  resolverEvento nova_substituicao: conteúdo vem do banco, não do cliente
//   CW-9  resolverEvento: quem não é o autor recebe 403
//   CW-10 resolverEvento novo_voluntario: ref determinístico por (substituição, voluntário)
//   CW-11 resolverEvento membro_pendente e recusa_escala
//   CW-12 renderMensagem dos 4 eventos de coordenação
//   CW-13 validatePayload aceita os novos evento_tipo (send-whatsapp também os entende)
//   CW-14 chaveTelefone: formatos equivalentes → mesma chave; dedup usa a chave
//   CW-15 falha parcial: uns recebem, outros falham; reenvio só tenta quem falhou
//   CW-16 fallback CallMeBot: nunca para número que já recebeu pelo central
//   CW-17 fallback CallMeBot: matriz de decisão (legado, erro, recusado, entregue…)
//   CW-18 eventos.ts: erro de consulta → erro_consulta (500), nada é enviado
//   CW-19 eventos.ts: dado essencial ausente → dados_incompletos (422)
//   CW-20 eventos.ts: estado da substituição/membro validado por tipo de evento
//   CW-21 eventos.ts: isolamento por paróquia (solicitante/escala de outra paróquia)
//   CW-22 erro ao buscar a coordenação → resumo.erro e fallback por erro_central
//   CW-23 auxiliar recebe; ficha comum ligada a login com papel de responsável
//         (user_roles) na paróquia recebe; papel de outra paróquia ou papel
//         sem poder (servidor/lider) não; ficha pelos dois critérios = 1 envio
//   CW-24 login de responsável sem ficha de membro não gera envio
//   CW-25 erro ao ler user_roles → erro_consulta_coordenacao, nada é enviado

import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  chaveTelefone,
  decidirFallbackCallMeBot,
  notificarCoordenacaoWhatsApp,
  type ResumoCoordenacao,
  selecionarDestinatarios,
  uuidDeterministico,
} from "../_shared/coord-whatsapp.ts";
import { renderMensagem, validatePayload } from "../_shared/whatsapp-contracts.ts";
import type { IWhatsAppProvider, SendResult } from "../_shared/whatsapp-provider.ts";
import { resolverEvento } from "./eventos.ts";

// ── Banco falso (subconjunto do PostgREST usado pelo código) ─────────────────

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, falharTabelas: string[] = []) {
  tables.whatsapp_sends ??= [];
  let seq = 0;

  function query(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" = "select";
    let payload: Row = {};
    const q = {
      select(_c?: string) { return q; },
      eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return q; },
      in(k: string, vs: unknown[]) { filters.push((r) => vs.includes(r[k])); return q; },
      order(_k: string) { return q; },
      insert(row: Row) { op = "insert"; payload = row; return q; },
      update(p: Row) { op = "update"; payload = p; return q; },
      run(): { data: Row[]; error: { message: string } | null } {
        if (falharTabelas.includes(table)) return { data: [], error: { message: `falha simulada em ${table}` } };
        const rows = tables[table] ?? [];
        if (op === "insert") {
          const r = { id: `send-${++seq}`, ...payload };
          rows.push(r); tables[table] = rows;
          return { data: [r], error: null };
        }
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "update") { hit.forEach((r) => Object.assign(r, payload)); return { data: hit, error: null }; }
        return { data: hit, error: null };
      },
      maybeSingle() { const { data, error } = q.run(); return Promise.resolve({ data: data[0] ?? null, error }); },
      single() { const { data } = q.run(); return Promise.resolve({ data: data[0] ?? null, error: data[0] ? null : { message: "0 rows" } }); },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
        return Promise.resolve(q.run()).then(res, rej);
      },
    };
    return q;
  }

  // Emula _pode_enviar_whatsapp (migration 170)
  function rpc(name: string, a: Row) {
    if (name !== "_pode_enviar_whatsapp") return Promise.resolve({ data: null, error: { message: "rpc?" } });
    const m = (tables.membros ?? []).find((r) => r.id === a.p_membro_id && r.ativo === true);
    const out = (pode: boolean, telefone: unknown, motivo: string | null) =>
      Promise.resolve({ data: [{ pode, telefone, motivo }], error: null });
    if (!m) return out(false, null, "membro_nao_encontrado");
    if (!m.conta_ativada) return out(false, null, "conta_nao_ativada");
    if (!m.whatsapp_opt_in) return out(false, null, "sem_consentimento");
    if (!m.whatsapp_telefone) return out(false, null, "telefone_ausente");
    const dup = tables.whatsapp_sends.some((s) =>
      s.membro_id === a.p_membro_id && s.evento_tipo === a.p_evento_tipo &&
      s.evento_ref_id === a.p_evento_ref_id && ["pending", "sent"].includes(s.status as string));
    if (dup) return out(false, null, "duplicado");
    return out(true, m.whatsapp_telefone, null);
  }

  // deno-lint-ignore no-explicit-any
  return { from: query, rpc, tables } as any;
}

class FakeProvider implements IWhatsAppProvider {
  readonly name = "fake";
  enviados: Array<{ tel: string; msg: string }> = [];
  /** falhar=true: todos falham; Set: só esses telefones falham (falha parcial). */
  constructor(private falhar: boolean | Set<string> = false) {}
  send(tel: string, msg: string): Promise<SendResult> {
    if (this.falhar === true || (this.falhar instanceof Set && this.falhar.has(tel))) return Promise.resolve({ ok: false, status: "failed", httpStatus: 500, detail: "boom" });
    this.enviados.push({ tel, msg });
    return Promise.resolve({ ok: true, providerRef: "ref-" + this.enviados.length });
  }
}

const P = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const SUB = "33333333-3333-4333-8333-333333333333";
const EM = "44444444-4444-4444-8444-444444444444";
const ESC = "55555555-5555-4555-8555-555555555555";
const MIN = "66666666-6666-4666-8666-666666666666";

let telSeq = 0;
function membro(id: string, extra: Row = {}): Row {
  telSeq++;
  return {
    id, nome: `Pessoa ${id}`, paroquia_id: P, ativo: true, conta_ativada: true,
    tipo_acesso: "coordenador", whatsapp_opt_in: true, whatsapp_telefone: "5511900" + String(telSeq).padStart(6, "0"),
    ...extra,
  };
}

function cenario(falharTabelas: string[] = []) {
  return fakeDb({
    paroquias: [{ id: P, nome: "Paróquia São José" }],
    membros: [
      membro("c1", { nome: "Ana Coordenadora" }),
      membro("v1", { tipo_acesso: "vice", nome: "Beto Vice" }),
      membro("a1", { tipo_acesso: "administrador", nome: "Carla Admin" }),
      membro("m3", { tipo_acesso: "membro", nome: "Gil Membro" }),  // não é coordenação
      membro("m1", { tipo_acesso: "membro", nome: "Davi Membro" }), // solicitante
      membro("m2", { tipo_acesso: "membro", nome: "Eva Voluntária" }),
      membro("c-inativo", { ativo: false }),
      membro("c-outra", { paroquia_id: P2 }),
      membro("c-sem-optin", { whatsapp_opt_in: false }),
      membro("c-sem-tel", { whatsapp_telefone: null }),
      membro("c-tel-ruim", { whatsapp_telefone: "123" }),
      membro("c-nao-ativada", { conta_ativada: false }),
    ],
    substituicoes: [{
      id: SUB, paroquia_id: P, escala_membro_id: EM, solicitante_id: "m1", substituto_id: "m2",
      motivo_solicitacao: "Viagem a trabalho", status: "com_voluntario",
    }],
    escala_membros: [{ id: EM, escala_id: ESC, ministerio_id: MIN, membro_id: "m1", status: "recusado" }],
    escalas: [{ id: ESC, titulo: "Missa de Natal", data: "2026-12-24", hora_inicio: "20:00:00", paroquia_id: P }],
    ministerios: [{ id: MIN, nome: "Leitor" }],
  }, falharTabelas);
}

const ctxSub = {
  nome_solicitante: "Davi", escala: "Missa", data_escala: "24/12/2026", ministerio: "Leitor",
  paroquia_nome: "Paróquia São José",
};

// ── CW-1 a CW-7: envio ───────────────────────────────────────────────────────

Deno.test("CW-1/2 só coordenação ativa da paróquia com consentimento e telefone válido", async () => {
  const db = cenario();
  const prov = new FakeProvider();
  const r = await notificarCoordenacaoWhatsApp(db, prov, {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(r.resultados.map((x) => x.membro_id).sort(), ["a1", "c1", "v1"]);
  assertEquals([r.enviados, r.pulados, r.falhas], [3, 0, 0]);
  assertEquals(prov.enviados.length, 3);
});

Deno.test("CW-3 mesmo telefone em dois cadastros → uma mensagem só", () => {
  const rows = [
    { id: "x", nome: "X", whatsapp_opt_in: true, whatsapp_telefone: "+55 (11) 98888-7777" },
    { id: "y", nome: "Y", whatsapp_opt_in: true, whatsapp_telefone: "5511988887777" },
    { id: "x", nome: "X", whatsapp_opt_in: true, whatsapp_telefone: "5511988887777" },
  ];
  assertEquals(selecionarDestinatarios(rows).map((r) => r.id), ["x"]);
});

Deno.test("CW-4 autor do evento não recebe aviso sobre a própria ação", async () => {
  const db = cenario();
  const r = await notificarCoordenacaoWhatsApp(db, new FakeProvider(), {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
    excluirMembroIds: ["c1"],
  });
  assertEquals(r.resultados.map((x) => x.membro_id).sort(), ["a1", "v1"]);
});

Deno.test("CW-5 cada envio é registrado em whatsapp_sends (sent, só hash do telefone)", async () => {
  const db = cenario();
  await notificarCoordenacaoWhatsApp(db, new FakeProvider(), {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  const sends = db.tables.whatsapp_sends as Row[];
  assertEquals(sends.length, 3);
  for (const s of sends) {
    assertEquals(s.status, "sent");
    assertEquals(s.evento_tipo, "coord_nova_substituicao");
    assertEquals(s.evento_ref_id, SUB);
    assertEquals(s.paroquia_id, P);
    assertMatch(s.telefone_hash as string, /^[0-9a-f]{64}$/);
  }
});

Deno.test("CW-6 repetir o mesmo evento não reenvia (dedup)", async () => {
  const db = cenario();
  const prov = new FakeProvider();
  const input = { paroquiaId: P, eventoTipo: "coord_nova_substituicao" as const, eventoRefId: SUB, contexto: ctxSub };
  await notificarCoordenacaoWhatsApp(db, prov, input);
  const r2 = await notificarCoordenacaoWhatsApp(db, prov, input);
  assertEquals([r2.enviados, r2.pulados], [0, 3]);
  assert(r2.resultados.every((x) => x.motivo === "duplicado"));
  assertEquals(prov.enviados.length, 3);
});

Deno.test("CW-7 falha do provider → 'failed' e contada em falhas", async () => {
  const db = cenario();
  const r = await notificarCoordenacaoWhatsApp(db, new FakeProvider(true), {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals([r.enviados, r.falhas], [0, 3]);
  assert((db.tables.whatsapp_sends as Row[]).every((s) => s.status === "failed"));
});

// ── CW-8 a CW-11: resolução do evento ────────────────────────────────────────

const APP = "https://app.test";

Deno.test("CW-8 nova_substituicao: conteúdo vem do banco", async () => {
  const ev = await resolverEvento(cenario(), "nova_substituicao", SUB, ["m1"], APP);
  assert(!("erro" in ev));
  assertEquals(ev.paroquiaId, P);
  assertEquals(ev.eventoTipo, "coord_nova_substituicao");
  assertEquals(ev.eventoRefId, SUB);
  assertEquals(ev.autorMembroId, "m1");
  assertEquals(ev.contexto, {
    escala: "Missa de Natal", data_escala: "24/12/2026", hora_escala: "20:00", ministerio: "Leitor",
    paroquia_nome: "Paróquia São José", link_painel: `${APP}/substituicoes`,
    nome_solicitante: "Davi Membro", motivo: "Viagem a trabalho",
  });
});

Deno.test("CW-9 quem não é o autor recebe 403; service_role (null) passa", async () => {
  const db = cenario();
  const e1 = await resolverEvento(db, "nova_substituicao", SUB, ["m2"], APP);
  assertEquals(e1, { erro: "Forbidden", status: 403 });
  const e2 = await resolverEvento(db, "novo_voluntario", SUB, ["m1"], APP);
  assertEquals(e2, { erro: "Forbidden", status: 403 });
  const e3 = await resolverEvento(db, "membro_pendente", "77777777-7777-4777-8777-777777777777", ["m1"], APP);
  assertEquals((e3 as { status: number }).status, 404);
  const e4 = await resolverEvento(db, "nova_substituicao", "nao-uuid", ["m1"], APP);
  assertEquals((e4 as { status: number }).status, 400);
  const ok = await resolverEvento(db, "nova_substituicao", SUB, null, APP);
  assert(!("erro" in ok));
});

Deno.test("CW-10 novo_voluntario: ref determinístico por (substituição, voluntário)", async () => {
  const db = cenario();
  const ev = await resolverEvento(db, "novo_voluntario", SUB, ["m2"], APP);
  assert(!("erro" in ev));
  assertEquals(ev.eventoRefId, await uuidDeterministico("novo_voluntario", SUB, "m2"));
  assert(ev.eventoRefId !== await uuidDeterministico("novo_voluntario", SUB, "m3"));
  assertMatch(ev.eventoRefId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assertEquals(ev.contexto.nome_voluntario, "Eva Voluntária");
  assertEquals(ev.autorMembroId, "m2");
});

Deno.test("CW-11 membro_pendente e recusa_escala", async () => {
  const db = cenario();
  const mp = await resolverEvento(db, "membro_pendente", "m1", ["m1"], APP)
    .catch(() => null);
  // "m1" não é UUID → 400; usa um membro com id UUID
  assertEquals((mp as { status: number }).status, 400);
  const NOVO = "88888888-8888-4888-8888-888888888888";
  (db.tables.membros as Row[]).push(membro(NOVO, { tipo_acesso: "membro", nome: "Fábio Novo", email: "f@x.com" }));
  const ev = await resolverEvento(db, "membro_pendente", NOVO, [NOVO], APP);
  assert(!("erro" in ev));
  assertEquals(ev.eventoTipo, "coord_membro_pendente");
  assertEquals(ev.contexto.nome_membro, "Fábio Novo");
  assertEquals(ev.contexto.link_painel, `${APP}/membros`);

  const rec = await resolverEvento(db, "recusa_escala", SUB, ["m1"], APP);
  assert(!("erro" in rec));
  assertEquals(rec.eventoTipo, "coord_recusa_escala");
  assertEquals(rec.contexto.nome_membro, "Davi Membro");
});

// ── CW-12 / CW-13: templates e contrato ──────────────────────────────────────

Deno.test("CW-12 renderMensagem dos 4 eventos de coordenação", () => {
  const base = { nome_coordenador: "Ana", paroquia_nome: "Paróquia São José", link_painel: "https://x/s" };
  const sub = { ...base, nome_solicitante: "Davi", escala: "Missa de Natal", data_escala: "24/12/2026", hora_escala: "20:00", ministerio: "Leitor" };
  const m1 = renderMensagem("coord_nova_substituicao", { ...sub, motivo: "Viagem" });
  assertMatch(m1, /Paz e bem, Ana/); assertMatch(m1, /Davi/); assertMatch(m1, /\*24\/12\/2026\* às 20:00/); assertMatch(m1, /Viagem/);
  const m2 = renderMensagem("coord_novo_voluntario", { ...sub, nome_voluntario: "Eva" });
  assertMatch(m2, /Eva/); assertMatch(m2, /aprovação/);
  const m3 = renderMensagem("coord_membro_pendente", { ...base, nome_membro: "Fábio" });
  assertMatch(m3, /Fábio/); assert(!m3.includes("E-mail"));
  const m4 = renderMensagem("coord_recusa_escala", { ...base, nome_membro: "Davi", escala: "Missa", data_escala: "24/12/2026", ministerio: "Leitor" });
  assertMatch(m4, /recusou/); assertMatch(m4, /Não informado/);
  for (const m of [m1, m2, m3, m4]) assert(!m.includes("undefined"), m);
});

Deno.test("CW-13 validatePayload aceita os novos evento_tipo", () => {
  for (const t of ["coord_nova_substituicao", "coord_novo_voluntario", "coord_membro_pendente", "coord_recusa_escala"]) {
    assertEquals(validatePayload({
      membro_id: P, paroquia_id: P, evento_tipo: t, evento_ref_id: SUB, context: {},
    }), null);
  }
});

// ── CW-14 a CW-22: revisão do PR #27 ─────────────────────────────────────────

Deno.test("CW-14 chaveTelefone: formatos equivalentes → mesma chave", () => {
  const cel = "5511988887777";
  for (const f of [
    "5511988887777", "+55 (11) 98888-7777", "11988887777", "(11) 98888-7777",
    "011 98888-7777", "0055 11 98888-7777", "551188887777", "1188887777", "01188887777",
  ]) assertEquals(chaveTelefone(f), cel, f);
  // fixo (começa em 2–5) não ganha o 9
  assertEquals(chaveTelefone("(11) 3333-4444"), "551133334444");
  assertEquals(chaveTelefone("551133334444"), "551133334444");
  // inválidos
  assertEquals(chaveTelefone("123"), "");
  assertEquals(chaveTelefone(null), "");
  assertEquals(chaveTelefone("1234567890123456"), "");
  // dedup usa a chave: celular com e sem 9 e sem DDI = mesma pessoa
  const rows = [
    { id: "a", nome: "A", whatsapp_opt_in: true, whatsapp_telefone: "551188887777" },
    { id: "b", nome: "B", whatsapp_opt_in: true, whatsapp_telefone: "(11) 98888-7777" },
    { id: "c", nome: "C", whatsapp_opt_in: true, whatsapp_telefone: "+55 11 3333-4444" },
  ];
  assertEquals(selecionarDestinatarios(rows).map((r) => r.id), ["a", "c"]);
});

function telDe(db: { tables: Record<string, Row[]> }, id: string): string {
  return (db.tables.membros as Row[]).find((m) => m.id === id)!.whatsapp_telefone as string;
}

Deno.test("CW-15 falha parcial: uns recebem, outros falham; reenvio só tenta quem falhou", async () => {
  const db = cenario();
  const input = { paroquiaId: P, eventoTipo: "coord_nova_substituicao" as const, eventoRefId: SUB, contexto: ctxSub };
  const prov = new FakeProvider(new Set([telDe(db, "v1")]));   // só o vice falha
  const r1 = await notificarCoordenacaoWhatsApp(db, prov, input);
  assertEquals([r1.destinatarios, r1.enviados, r1.falhas], [3, 2, 1]);
  const porId = Object.fromEntries(r1.resultados.map((x) => [x.membro_id, x]));
  assert(porId.c1.enviado && porId.a1.enviado && !porId.v1.enviado);
  const sends = db.tables.whatsapp_sends as Row[];
  assertEquals(sends.filter((x) => x.status === "sent").length, 2);
  assertEquals(sends.filter((x) => x.status === "failed").map((x) => x.membro_id), ["v1"]);

  // reenvio do mesmo evento com o provider ok: só o vice recebe; c1/a1 bloqueados por dedup
  const prov2 = new FakeProvider();
  const r2 = await notificarCoordenacaoWhatsApp(db, prov2, input);
  assertEquals([r2.enviados, r2.pulados, r2.falhas], [1, 2, 0]);
  assertEquals(prov2.enviados.map((e) => e.tel), [telDe(db, "v1")]);
  // cada coordenador tem exatamente 1 'sent' para o evento
  for (const id of ["c1", "v1", "a1"]) {
    assertEquals(sends.filter((x) => x.membro_id === id && x.status === "sent").length, 1, id);
  }
});

Deno.test("CW-16 fallback CallMeBot não duplica quem já recebeu pelo central", async () => {
  const db = cenario();
  const input = { paroquiaId: P, eventoTipo: "coord_nova_substituicao" as const, eventoRefId: SUB, contexto: ctxSub };
  const r = await notificarCoordenacaoWhatsApp(db, new FakeProvider(new Set([telDe(db, "v1")])), input);
  const telC1 = telDe(db, "c1");                       // c1 recebeu
  const telV1 = telDe(db, "v1");                       // v1 falhou

  // CallMeBot é o número do c1 (em outro formato) → não reenvia
  const formatoC1 = "+" + telC1.slice(0, 2) + " (" + telC1.slice(2, 4) + ") " + telC1.slice(4);
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r }, formatoC1),
    { enviar: false, motivo: "ja_recebeu_central" });
  // CallMeBot é o número do v1 (que falhou) → fallback cobre a falha parcial
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r }, telV1),
    { enviar: true, motivo: "falha_parcial" });
  // número de fora da coordenação → fallback por falha parcial
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r }, "5521977776666"),
    { enviar: true, motivo: "falha_parcial" });

  // reenvio: c1 aparece como 'duplicado' (já recebeu antes) → continua sem fallback para c1
  const r2 = await notificarCoordenacaoWhatsApp(db, new FakeProvider(), input);
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r2 }, telC1),
    { enviar: false, motivo: "ja_recebeu_central" });
  // e agora todos receberam → nenhum fallback
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r2 }, "5521977776666"),
    { enviar: false, motivo: "entregue_central" });
});

Deno.test("CW-17 fallback CallMeBot: matriz de decisão", () => {
  const vazio: ResumoCoordenacao = { destinatarios: 0, enviados: 0, pulados: 0, falhas: 0, resultados: [] };
  const todosFalharam: ResumoCoordenacao = {
    destinatarios: 2, enviados: 0, pulados: 0, falhas: 2,
    resultados: [
      { membro_id: "x", enviado: false, pulado: false, motivo: "provider_failed", telefone_chave: "5511911112222" },
      { membro_id: "y", enviado: false, pulado: false, motivo: "provider_failed", telefone_chave: "5511933334444" },
    ],
  };
  const cmb = "5521977776666";
  assertEquals(decidirFallbackCallMeBot({ tipo: "nao_usado" }, cmb).motivo, "legado");
  assertEquals(decidirFallbackCallMeBot({ tipo: "erro_infra" }, cmb).motivo, "erro_central");
  assertEquals(decidirFallbackCallMeBot({ tipo: "recusado" }, cmb), { enviar: false, motivo: "evento_recusado" });
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: vazio }, cmb).motivo, "sem_destinatarios");
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: { ...vazio, erro: "x" } }, cmb).motivo, "erro_central");
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: todosFalharam }, cmb).motivo, "nenhum_recebeu");
  // falhou para o próprio número do CallMeBot → fallback ainda envia (não recebeu)
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: todosFalharam }, "11911112222").enviar, true);
});

Deno.test("CW-18 eventos.ts: erro de consulta → erro_consulta (500)", async () => {
  for (const t of ["substituicoes", "escala_membros", "escalas", "ministerios", "membros", "paroquias"]) {
    const ev = await resolverEvento(cenario([t]), "nova_substituicao", SUB, null, APP);
    assertEquals((ev as { erro: string }).erro, "erro_consulta", t);
    assertEquals((ev as { status: number }).status, 500, t);
  }
  const NOVO = "88888888-8888-4888-8888-888888888888";
  const db = cenario(["paroquias"]);
  (db.tables.membros as Row[]).push(membro(NOVO, { tipo_acesso: "membro", nome: "Fábio" }));
  assertEquals((await resolverEvento(db, "membro_pendente", NOVO, [NOVO], APP) as { erro: string }).erro, "erro_consulta");
});

Deno.test("CW-19 eventos.ts: dado essencial ausente → dados_incompletos (422)", async () => {
  const casos: Array<[string, (db: { tables: Record<string, Row[]> }) => void]> = [
    ["ministerio",        (db) => { db.tables.ministerios = []; }],
    ["ministerio.nome",   (db) => { db.tables.ministerios[0].nome = "  "; }],
    ["escala",            (db) => { db.tables.escalas = []; }],
    ["escala.data",       (db) => { db.tables.escalas[0].data = null; }],
    ["escala_membro",     (db) => { db.tables.escala_membros = []; }],
    ["solicitante.nome",  (db) => { (db.tables.membros as Row[]).find((m) => m.id === "m1")!.nome = null; }],
    ["paroquia.nome",     (db) => { db.tables.paroquias = []; }],
  ];
  for (const [rotulo, mutar] of casos) {
    const db = cenario();
    mutar(db);
    const ev = await resolverEvento(db, "nova_substituicao", SUB, ["m1"], APP);
    assertEquals((ev as { erro: string }).erro, "dados_incompletos", rotulo);
    assertEquals((ev as { status: number }).status, 422, rotulo);
  }
  const db = cenario();
  (db.tables.membros as Row[]).find((m) => m.id === "m2")!.nome = "";
  assertEquals((await resolverEvento(db, "novo_voluntario", SUB, ["m2"], APP) as { erro: string }).erro, "dados_incompletos");
  // título ausente não é essencial: usa o nome da função
  const db2 = cenario();
  db2.tables.escalas[0].titulo = null;
  const ok = await resolverEvento(db2, "nova_substituicao", SUB, ["m1"], APP);
  assert(!("erro" in ok));
  assertEquals(ok.contexto.escala, "Leitor");
});

Deno.test("CW-20 eventos.ts: estado validado por tipo de evento", async () => {
  const comStatus = (status: string) => { const db = cenario(); db.tables.substituicoes[0].status = status; return db; };
  for (const st of ["aprovada", "rejeitada", "cancelada"]) {
    for (const [ev, autor] of [["nova_substituicao", "m1"], ["recusa_escala", "m1"], ["novo_voluntario", "m2"]] as const) {
      const r = await resolverEvento(comStatus(st), ev, SUB, [autor], APP);
      assertEquals((r as { erro: string }).erro, "estado_invalido", `${ev}/${st}`);
    }
  }
  // novo_voluntario exige com_voluntario
  assertEquals((await resolverEvento(comStatus("solicitada"), "novo_voluntario", SUB, ["m2"], APP) as { erro: string }).erro, "estado_invalido");
  // nova_substituicao aceita solicitada e com_voluntario
  assert(!("erro" in await resolverEvento(comStatus("solicitada"), "nova_substituicao", SUB, ["m1"], APP)));
  assert(!("erro" in await resolverEvento(comStatus("com_voluntario"), "nova_substituicao", SUB, ["m1"], APP)));
  // recusa_escala exige escala_membros.status = 'recusado'
  const db = cenario(); db.tables.escala_membros[0].status = "confirmado";
  assertEquals((await resolverEvento(db, "recusa_escala", SUB, ["m1"], APP) as { erro: string }).erro, "estado_invalido");
  // membro_pendente exige membro ativo
  const NOVO = "88888888-8888-4888-8888-888888888888";
  const db2 = cenario();
  (db2.tables.membros as Row[]).push(membro(NOVO, { tipo_acesso: "membro", nome: "Fábio", ativo: false }));
  assertEquals((await resolverEvento(db2, "membro_pendente", NOVO, null, APP) as { erro: string }).erro, "estado_invalido");
  // autoria é checada antes do estado (não revela estado a terceiros)
  assertEquals((await resolverEvento(comStatus("aprovada"), "nova_substituicao", SUB, ["m2"], APP) as { erro: string }).erro, "Forbidden");
});

Deno.test("CW-21 eventos.ts: isolamento por paróquia", async () => {
  const db = cenario();
  (db.tables.membros as Row[]).find((m) => m.id === "m1")!.paroquia_id = P2;
  assertEquals((await resolverEvento(db, "nova_substituicao", SUB, ["m1"], APP) as { erro: string }).erro, "paroquia_divergente");
  const db2 = cenario();
  db2.tables.escalas[0].paroquia_id = P2;
  assertEquals((await resolverEvento(db2, "nova_substituicao", SUB, ["m1"], APP) as { erro: string }).erro, "paroquia_divergente");
  // e o envio só alcança coordenação da paróquia do evento (c-outra é de P2)
  const r = await notificarCoordenacaoWhatsApp(cenario(), new FakeProvider(), {
    paroquiaId: P2, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(r.resultados.map((x) => x.membro_id), ["c-outra"]);
});

Deno.test("CW-22 erro ao buscar a coordenação → resumo.erro e fallback erro_central", async () => {
  const db = cenario();
  const prov = new FakeProvider();
  // falha só na leitura de membros (o gate/insert não chegam a rodar)
  const dbFalha = fakeDb(db.tables, ["membros"]);
  const r = await notificarCoordenacaoWhatsApp(dbFalha, prov, {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(r.erro, "erro_consulta_coordenacao");
  assertEquals(prov.enviados.length, 0);
  assertEquals((db.tables.whatsapp_sends as Row[]).length, 0);
  assertEquals(decidirFallbackCallMeBot({ tipo: "executado", resumo: r }, "5521977776666").motivo, "erro_central");
});

// ── CW-23 a CW-25: auxiliares e logins de responsável (user_roles) ───────────

function cenarioPapeis() {
  const db = cenario();
  const ms = db.tables.membros as Row[];
  ms.push(membro("aux", { tipo_acesso: "auxiliar", nome: "Hugo Auxiliar" }));
  ms.push(membro("resp", { tipo_acesso: "membro", nome: "Iara Responsável", auth_user_id: "u-resp" }));
  ms.push(membro("adm-p", { tipo_acesso: "membro", nome: "João AdminParoquial", auth_user_id: "u-admp" }));
  ms.push(membro("dupla", { tipo_acesso: "coordenador", nome: "Kátia Dupla", auth_user_id: "u-dupla" }));
  ms.push(membro("outra-p", { tipo_acesso: "membro", nome: "Lia", auth_user_id: "u-outra" }));
  ms.push(membro("servidor", { tipo_acesso: "membro", nome: "Max", auth_user_id: "u-serv" }));
  ms.push(membro("resp-inativo", { tipo_acesso: "membro", ativo: false, auth_user_id: "u-inat" }));
  db.tables.user_roles = [
    { user_id: "u-resp",  paroquia_id: P,  role: "coordenador" },
    { user_id: "u-admp",  paroquia_id: P,  role: "admin_paroquial" },
    { user_id: "u-dupla", paroquia_id: P,  role: "coordenador" },      // também tem ficha de coordenador
    { user_id: "u-outra", paroquia_id: P2, role: "coordenador" },      // papel em outra paróquia
    { user_id: "u-serv",  paroquia_id: P,  role: "servidor" },         // papel sem poder de coordenação
    { user_id: "u-lider", paroquia_id: P,  role: "lider" },
    { user_id: "u-inat",  paroquia_id: P,  role: "coordenador" },      // ficha inativa
    { user_id: "u-sem-ficha", paroquia_id: P, role: "super_admin" },  // login sem ficha
  ];
  return db;
}

Deno.test("CW-23 auxiliar e ficha ligada a papel de responsável recebem; sem duplicar", async () => {
  const db = cenarioPapeis();
  const prov = new FakeProvider();
  const r = await notificarCoordenacaoWhatsApp(db, prov, {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(
    r.resultados.map((x) => x.membro_id).sort(),
    ["a1", "adm-p", "aux", "c1", "dupla", "resp", "v1"],
  );
  assertEquals([r.enviados, r.falhas], [7, 0]);
  // "dupla" (ficha de coordenador + papel) recebeu uma vez só
  const sends = db.tables.whatsapp_sends as Row[];
  assertEquals(sends.filter((x) => x.membro_id === "dupla").length, 1);
  assertEquals(prov.enviados.length, 7);
});

Deno.test("CW-24 login de responsável sem ficha não gera envio nem registro", async () => {
  const db = cenario();
  db.tables.user_roles = [{ user_id: "u-sem-ficha", paroquia_id: P, role: "super_admin" }];
  const r = await notificarCoordenacaoWhatsApp(db, new FakeProvider(), {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(r.resultados.map((x) => x.membro_id).sort(), ["a1", "c1", "v1"]);
  assert((db.tables.whatsapp_sends as Row[]).every((x) => typeof x.membro_id === "string"));
});

Deno.test("CW-25 erro ao ler user_roles → erro_consulta_coordenacao, nada é enviado", async () => {
  const base = cenarioPapeis();
  const prov = new FakeProvider();
  const r = await notificarCoordenacaoWhatsApp(fakeDb(base.tables, ["user_roles"]), prov, {
    paroquiaId: P, eventoTipo: "coord_nova_substituicao", eventoRefId: SUB, contexto: ctxSub,
  });
  assertEquals(r.erro, "erro_consulta_coordenacao");
  assertEquals(prov.enviados.length, 0);
  assertEquals((base.tables.whatsapp_sends as Row[]).length, 0);
});
