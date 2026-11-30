// Executar: bun test supabase/functions/_shared/whatsapp-reconciliar-core.test.ts
import { describe, expect, test } from "bun:test";
import { reconciliar } from "./whatsapp-reconciliar-core.ts";

const AGORA = Date.parse("2026-11-30T15:00:00Z");
const iso = (msAtras: number) => new Date(AGORA - msAtras).toISOString();
const REF1 = "11111111-1111-4111-8111-111111111111";
const REF2 = "22222222-2222-4222-8222-222222222222";
const REF3 = "33333333-3333-4333-8333-333333333333";

type Linha = Record<string, unknown>;

/** Banco falso em memória: só o que a reconciliação usa. */
function bancoFalso(sends: Linha[], extras: { membros?: Record<string, Linha>; notificacoes?: Linha[] } = {}) {
  const notificacoes = extras.notificacoes ?? [];
  const log = { updates: [] as { tabela: string; patch: Linha; id: unknown }[], notificacoesInseridas: [] as Linha[] };

  function builder(tabela: string) {
    const filtros: ((l: Linha) => boolean)[] = [];
    let modo: "select" | "update" | "insert" = "select";
    let patch: Linha = {};
    let head = false;
    let limite = 1000;
    let idAlvo: unknown;
    const b: any = {
      select(_c?: string, opts?: { head?: boolean }) { head = !!opts?.head; return b; },
      update(p: Linha) { modo = "update"; patch = p; return b; },
      insert(p: Linha) { modo = "insert"; patch = p; return b; },
      eq(c: string, v: unknown) { if (modo === "update" && c === "id") idAlvo = v; filtros.push((l) => l[c] === v); return b; },
      not(c: string, _op: string, _v: unknown) { filtros.push((l) => l[c] != null); return b; },
      is(c: string, v: unknown) { filtros.push((l) => (l[c] ?? null) === v); return b; },
      in(c: string, vs: unknown[]) { filtros.push((l) => vs.includes(l[c])); return b; },
      or(expr: string) {
        // "entrega_status.is.null,entrega_status.in.(queued,sending)"
        filtros.push((l) => expr.includes("is.null") && l.entrega_status == null || (expr.includes("in.(queued,sending)") && ["queued", "sending"].includes(l.entrega_status as string)));
        return b;
      },
      gte(c: string, v: string) { filtros.push((l) => String(l[c] ?? "") >= v); return b; },
      order() { return b; },
      limit(n: number) { limite = n; return b; },
      maybeSingle() { return Promise.resolve({ data: tabela === "membros" ? (extras.membros ?? {})[String(idDoFiltro())] ?? null : null, error: null }); },
      then(res: (v: unknown) => unknown) { return Promise.resolve(exec()).then(res); },
    };
    let ultimoEqId: unknown;
    const eqOrig = b.eq;
    b.eq = (c: string, v: unknown) => { if (c === "id") ultimoEqId = v; return eqOrig(c, v); };
    const idDoFiltro = () => ultimoEqId;
    function exec() {
      if (tabela === "whatsapp_sends") {
        if (modo === "update") {
          const alvo = sends.find((l) => l.id === idAlvo);
          if (alvo) Object.assign(alvo, patch);
          log.updates.push({ tabela, patch, id: idAlvo });
          return { error: null };
        }
        return { data: sends.filter((l) => filtros.every((f) => f(l))).slice(0, limite), error: null };
      }
      if (tabela === "notificacoes") {
        if (modo === "insert") { notificacoes.push(patch); log.notificacoesInseridas.push(patch); return { error: null }; }
        const r = notificacoes.filter((l) => filtros.every((f) => f(l)));
        return head ? { count: r.length, error: null } : { data: r, error: null };
      }
      return { data: null, error: null };
    }
    return b;
  }
  return { client: { from: (t: string) => builder(t) }, log, notificacoes, sends };
}

type Chamada = { url: string; init?: RequestInit };
function fetchFalso(estados: Record<string, { status: number; body?: unknown }>) {
  const chamadas: Chamada[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    chamadas.push({ url, init });
    const srv = Object.entries(estados).find(([ref]) => url.endsWith("/notifications/" + ref));
    if (srv) {
      const { status, body } = srv[1];
      return new Response(JSON.stringify(body ?? {}), { status });
    }
    return new Response("{}", { status: 200 }); // send-email / send-push
  }) as unknown as typeof fetch;
  return { fn, chamadas };
}

const envio = (id: string, ref: string | null, extra: Linha = {}): Linha => ({
  id, membro_id: "m-" + id, paroquia_id: "p1", evento_tipo: "escala_publicada",
  status: "sent", provider_ref: ref, mensagem: "Escala publicada: Missa 7h", enviado_em: iso(60_000),
  entrega_status: null, reserva_em: null, ...extra,
});
const membros = (ids: string[]) => Object.fromEntries(ids.map((i) => ["m-" + i, { nome: "Ana", email: "ana@x.com", auth_user_id: "u-" + i, paroquias: { nome: "Paróquia X" } }]));

function deps(banco: ReturnType<typeof bancoFalso>, f: ReturnType<typeof fetchFalso>, over: Record<string, unknown> = {}) {
  return {
    admin: banco.client, fetchFn: f.fn, supabaseUrl: "https://x.supabase.co",
    srvUrl: "https://srv.example", srvKey: "KEY", anonKey: "ANON", agora: AGORA,
    getSecret: async () => "segredo", ...over,
  };
}

describe("reconciliar", () => {
  test("sent no serviço: grava entrega 'sent', sem reserva nem alerta", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "sent" } } });
    const r = await reconciliar(deps(b, f));
    expect(r).toEqual({ verificados: 1, finais: 1, reservas: 0, alertas: 0 });
    expect(b.sends[0].entrega_status).toBe("sent");
    expect(f.chamadas.filter((c) => c.url.includes("/functions/v1/")).length).toBe(0);
    expect(f.chamadas[0].init?.headers).toMatchObject({ Authorization: "Bearer KEY" });
  });

  test("failed: reserva por e-mail e push uma única vez + alerta à coordenação", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "failed" } } });
    const r = await reconciliar(deps(b, f));
    expect(r).toEqual({ verificados: 1, finais: 1, reservas: 1, alertas: 1 });
    expect(b.sends[0].entrega_status).toBe("failed");
    expect(b.sends[0].reserva_canais).toBe("email,push");
    expect(b.sends[0].reserva_em).toBeTruthy();
    const email = f.chamadas.find((c) => c.url.endsWith("/send-email"))!;
    expect(JSON.parse(String(email.init?.body))).toMatchObject({ template: "aviso_reserva", to: "ana@x.com", mensagem: "Escala publicada: Missa 7h" });
    expect((email.init?.headers as Record<string, string>)["x-email-secret"]).toBe("segredo");
    const push = f.chamadas.find((c) => c.url.endsWith("/send-push"))!;
    expect(JSON.parse(String(push.init?.body))).toMatchObject({ user_ids: ["u-a"], url: "/portal-membro" });
    expect(b.log.notificacoesInseridas[0]).toMatchObject({ paroquia_id: "p1", tipo: "alerta", apenas_coordenacao: true });

    // segunda execução: não repete nada
    const f2 = fetchFalso({});
    const r2 = await reconciliar(deps(b, f2));
    expect(r2).toEqual({ verificados: 0, finais: 0, reservas: 0, alertas: 0 });
    expect(f2.chamadas.length).toBe(0);
  });

  test("queued recente: continua pendente; queued antigo: 'parado' com reserva", async () => {
    const b = bancoFalso(
      [envio("novo", REF1, { enviado_em: iso(30_000) }), envio("velho", REF2, { enviado_em: iso(11 * 60_000) })],
      { membros: membros(["novo", "velho"]) },
    );
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "queued" } }, [REF2]: { status: 200, body: { status: "queued" } } });
    const r = await reconciliar(deps(b, f));
    expect(r.reservas).toBe(1);
    expect(b.sends.find((s) => s.id === "novo")!.entrega_status).toBe("queued");
    expect(b.sends.find((s) => s.id === "novo")!.reserva_em).toBeNull();
    expect(b.sends.find((s) => s.id === "velho")!.entrega_status).toBe("parado");
  });

  test("notificationSrv fora do ar: nada muda e nada é reenviado", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ [REF1]: { status: 503 } });
    const r = await reconciliar(deps(b, f));
    expect(r.reservas).toBe(0);
    expect(b.sends[0].entrega_status).toBeNull();
  });

  test("404 do serviço conta como 'unknown' (espera o limite antes da reserva)", async () => {
    const b = bancoFalso([envio("a", REF1, { enviado_em: iso(60_000) })], { membros: membros(["a"]) });
    const f = fetchFalso({ [REF1]: { status: 404 } });
    const r = await reconciliar(deps(b, f));
    expect(r.reservas).toBe(0);
    expect(b.sends[0].entrega_status).toBe("sending");
  });

  test("envio simulado (sem UUID): marcado 'sent' sem consultar o serviço", async () => {
    const b = bancoFalso([envio("a", "simulated")], { membros: membros(["a"]) });
    const f = fetchFalso({});
    const r = await reconciliar(deps(b, f));
    expect(r.finais).toBe(1);
    expect(b.sends[0].entrega_status).toBe("sent");
    expect(f.chamadas.length).toBe(0);
  });

  test("alerta não se repete dentro de 6 horas", async () => {
    const b = bancoFalso([envio("a", REF1), envio("b", REF2)], {
      membros: membros(["a", "b"]),
      notificacoes: [{ paroquia_id: "p1", titulo: "WhatsApp não está entregando avisos", created_at: iso(60 * 60_000) }],
    });
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "failed" } }, [REF2]: { status: 200, body: { status: "expired" } } });
    const r = await reconciliar(deps(b, f));
    expect(r.reservas).toBe(2);
    expect(r.alertas).toBe(0);
  });

  test("membro sem e-mail nem push: marca 'nenhum' e não repete", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: { "m-a": { nome: "Ana", email: null, auth_user_id: null, paroquias: { nome: "X" } } } });
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "failed" } } });
    await reconciliar(deps(b, f));
    expect(b.sends[0].reserva_canais).toBe("nenhum");
    const r2 = await reconciliar(deps(b, fetchFalso({})));
    expect(r2.reservas).toBe(0);
  });

  test("sem NOTIFICATION_SRV: ainda processa reservas pendentes já marcadas", async () => {
    const b = bancoFalso([envio("a", REF1, { entrega_status: "failed" })], { membros: membros(["a"]) });
    const f = fetchFalso({});
    const r = await reconciliar(deps(b, f, { srvUrl: "", srvKey: "" }));
    expect(r.verificados).toBe(0);
    expect(r.reservas).toBe(1);
  });

  test("mensagem não guardada (envio antigo): usa texto genérico", async () => {
    const b = bancoFalso([envio("a", REF1, { mensagem: null })], { membros: membros(["a"]) });
    const f = fetchFalso({ [REF1]: { status: 200, body: { status: "failed" } } });
    await reconciliar(deps(b, f));
    const email = f.chamadas.find((c) => c.url.endsWith("/send-email"))!;
    expect(JSON.parse(String(email.init?.body)).mensagem).toContain("novo aviso");
  });
});
