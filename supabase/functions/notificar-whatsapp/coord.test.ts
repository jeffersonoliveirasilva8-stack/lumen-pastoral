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

import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { notificarCoordenacaoWhatsApp, selecionarDestinatarios, uuidDeterministico } from "../_shared/coord-whatsapp.ts";
import { renderMensagem, validatePayload } from "../_shared/whatsapp-contracts.ts";
import type { IWhatsAppProvider, SendResult } from "../_shared/whatsapp-provider.ts";
import { resolverEvento } from "./eventos.ts";

// ── Banco falso (subconjunto do PostgREST usado pelo código) ─────────────────

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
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
      run() {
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
      maybeSingle() { const { data } = q.run(); return Promise.resolve({ data: data[0] ?? null, error: null }); },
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
  constructor(private falhar = false) {}
  send(tel: string, msg: string): Promise<SendResult> {
    if (this.falhar) return Promise.resolve({ ok: false, status: "failed", httpStatus: 500, detail: "boom" });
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

function cenario() {
  return fakeDb({
    paroquias: [{ id: P, nome: "Paróquia São José" }],
    membros: [
      membro("c1", { nome: "Ana Coordenadora" }),
      membro("v1", { tipo_acesso: "vice", nome: "Beto Vice" }),
      membro("a1", { tipo_acesso: "administrador", nome: "Carla Admin" }),
      membro("aux", { tipo_acesso: "auxiliar" }),                 // não é coordenação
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
    escala_membros: [{ id: EM, escala_id: ESC, ministerio_id: MIN }],
    escalas: [{ id: ESC, titulo: "Missa de Natal", data: "2026-12-24", hora_inicio: "20:00:00" }],
    ministerios: [{ id: MIN, nome: "Leitor" }],
  });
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
