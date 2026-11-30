// Executar: bun test supabase/functions/_shared/whatsapp-reconciliar-core.test.ts
import { describe, expect, test } from "bun:test";
import { ALERTA_CRITICO_TITULO, ALERTA_INCERTO_TITULO, ALERTA_TITULO, reconciliar } from "./whatsapp-reconciliar-core.ts";
import { MAX_TENTATIVAS_RESERVA } from "./whatsapp-reconciliacao.ts";

const AGORA = Date.parse("2026-11-30T15:00:00Z");
const iso = (msAtras: number) => new Date(AGORA - msAtras).toISOString();
const REF1 = "11111111-1111-4111-8111-111111111111";
const REF2 = "22222222-2222-4222-8222-222222222222";

type Linha = Record<string, unknown>;
type Opts = {
  membros?: Record<string, Linha>;
  notificacoes?: Linha[];
  /** Devolve true para fazer um update de whatsapp_sends falhar. */
  falhaUpdate?: (patch: Linha) => boolean;
};

/** Banco falso em memória: só o que a reconciliação usa. */
function bancoFalso(sends: Linha[], extras: Opts = {}) {
  const notificacoes = extras.notificacoes ?? [];
  const log = { updates: [] as { patch: Linha; id: unknown; ok: boolean }[], notificacoesInseridas: [] as Linha[] };

  function orFiltro(expr: string): (l: Linha) => boolean {
    const regras: ((l: Linha) => boolean)[] = [];
    for (const m of expr.matchAll(/(\w+)\.is\.null/g)) regras.push((l) => l[m[1]] == null);
    for (const m of expr.matchAll(/(\w+)\.in\.\(([^)]*)\)/g)) regras.push((l) => m[2].split(",").includes(l[m[1]] as string));
    for (const m of expr.matchAll(/(\w+)\.lte\.([^,]+)/g)) regras.push((l) => l[m[1]] != null && String(l[m[1]]) <= m[2]);
    return (l) => regras.some((r) => r(l));
  }

  function builder(tabela: string) {
    const filtros: ((l: Linha) => boolean)[] = [];
    let modo: "select" | "update" | "insert" = "select";
    let patch: Linha = {};
    let head = false;
    let limite = 1000;
    let idEq: unknown;
    const b: any = {
      select(_c?: string, opts?: { head?: boolean }) { head = !!opts?.head; return b; },
      update(p: Linha) { modo = "update"; patch = p; return b; },
      insert(p: Linha) { modo = "insert"; patch = p; return b; },
      eq(c: string, v: unknown) { if (c === "id") idEq = v; filtros.push((l) => l[c] === v); return b; },
      lt(c: string, v: number) { filtros.push((l) => Number(l[c] ?? 0) < v); return b; },
      not(c: string) { filtros.push((l) => l[c] != null); return b; },
      is(c: string, v: unknown) { filtros.push((l) => (l[c] ?? null) === v); return b; },
      or(expr: string) { filtros.push(orFiltro(expr)); return b; },
      gte(c: string, v: string | number) { filtros.push((l) => typeof v === "number" ? Number(l[c] ?? 0) >= v : String(l[c] ?? "") >= v); return b; },
      lte(c: string, v: string) { filtros.push((l) => l[c] != null && String(l[c]) <= v); return b; },
      order() { return b; },
      limit(n: number) { limite = n; return b; },
      maybeSingle() {
        return Promise.resolve({ data: tabela === "membros" ? (extras.membros ?? {})[String(idEq)] ?? null : null, error: null });
      },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(exec()).then(res, rej); },
    };
    function exec() {
      if (tabela === "whatsapp_sends") {
        if (modo === "update") {
          if (extras.falhaUpdate?.(patch)) {
            log.updates.push({ patch, id: idEq, ok: false });
            return { data: null, error: { message: "falha simulada" } };
          }
          const alvos = sends.filter((l) => filtros.every((f) => f(l)));
          for (const a of alvos) Object.assign(a, patch);
          log.updates.push({ patch, id: idEq, ok: true });
          return { data: alvos.map((a) => ({ id: a.id })), error: null };
        }
        return { data: sends.filter((l) => filtros.every((f) => f(l))).slice(0, limite), error: null };
      }
      if (tabela === "notificacoes") {
        if (modo === "insert") { notificacoes.push({ ...patch, created_at: new Date(AGORA).toISOString() }); log.notificacoesInseridas.push(patch); return { error: null }; }
        const r = notificacoes.filter((l) => filtros.every((f) => f(l)));
        return head ? { count: r.length, error: null } : { data: r, error: null };
      }
      return { data: null, error: null };
    }
    return b;
  }
  return { client: { from: (t: string) => builder(t) }, log, notificacoes, sends };
}

type Resp = { status: number; body?: unknown };
type Chamada = { url: string; init?: RequestInit };
type Cenario = {
  srv?: Record<string, Resp>;
  email?: Resp | "erro";
  push?: Resp | "erro";
};
function fetchFalso(c: Cenario = {}) {
  const chamadas: Chamada[] = [];
  const resp = (r: Resp) => new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  const fn = (async (url: string, init?: RequestInit) => {
    chamadas.push({ url, init });
    const srv = Object.entries(c.srv ?? {}).find(([ref]) => url.endsWith("/notifications/" + ref));
    if (srv) return resp(srv[1]);
    if (url.endsWith("/send-email")) {
      if (c.email === "erro") throw new Error("rede");
      return resp(c.email ?? { status: 200, body: { ok: true } });
    }
    if (url.endsWith("/send-push")) {
      if (c.push === "erro") throw new Error("rede");
      return resp(c.push ?? { status: 200, body: { sent: 1, failed: 0 } });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, chamadas, enviosReserva: () => chamadas.filter((x) => x.url.includes("/functions/v1/")) };
}

const FALHOU_SRV = (ref: string) => ({ [ref]: { status: 200, body: { status: "failed" } } });

const envio = (id: string, ref: string | null, extra: Linha = {}): Linha => ({
  id, membro_id: "m-" + id, paroquia_id: "p1", evento_tipo: "escala_publicada",
  status: "sent", provider_ref: ref, mensagem: "Escala publicada: Missa 7h", enviado_em: iso(60_000),
  entrega_status: null, reserva_status: null, reserva_tentativas: 0, reserva_proxima_em: null, reserva_em: null, ...extra,
});
const membros = (ids: string[]) => Object.fromEntries(ids.map((i) => ["m-" + i, { nome: "Ana", email: "ana@x.com", auth_user_id: "u-" + i, paroquias: { nome: "Paróquia X" } }]));

function deps(banco: ReturnType<typeof bancoFalso>, f: ReturnType<typeof fetchFalso>, over: Record<string, unknown> = {}) {
  return {
    admin: banco.client, fetchFn: f.fn, supabaseUrl: "https://x.supabase.co",
    srvUrl: "https://srv.example", srvKey: "KEY", anonKey: "ANON", agora: AGORA,
    getEnv: () => "segredo", ...over,
  };
}
const depoisDe = (min: number) => ({ agora: AGORA + min * 60_000 });

describe("estado real no notificationSrv", () => {
  test("sent: 'aceito_provedor' (não é confirmação de chegada), sem reserva nem alerta", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: { [REF1]: { status: 200, body: { status: "sent" } } } });
    const r = await reconciliar(deps(b, f));
    expect(r).toMatchObject({ verificados: 1, finais: 1, reservas: 0, alertas: 0 });
    expect(b.sends[0].entrega_status).toBe("aceito_provedor");
    expect(b.sends[0].reserva_status).toBeNull();
    expect(f.enviosReserva().length).toBe(0);
    expect(f.chamadas[0].init?.headers).toMatchObject({ Authorization: "Bearer KEY" });
  });

  test("queued recente continua pendente; queued antigo vira 'parado' e vai para a reserva", async () => {
    const b = bancoFalso(
      [envio("novo", REF1, { enviado_em: iso(30_000) }), envio("velho", REF2, { enviado_em: iso(11 * 60_000) })],
      { membros: membros(["novo", "velho"]) },
    );
    const f = fetchFalso({ srv: { [REF1]: { status: 200, body: { status: "queued" } }, [REF2]: { status: 200, body: { status: "queued" } } } });
    const r = await reconciliar(deps(b, f));
    expect(r.reservas).toBe(1);
    const novo = b.sends.find((s) => s.id === "novo")!;
    expect(novo.entrega_status).toBe("na_fila");
    expect(novo.reserva_status).toBeNull();
    expect(b.sends.find((s) => s.id === "velho")!.entrega_status).toBe("parado");
  });

  test("notificationSrv fora do ar: nada muda e nada é reenviado", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const r = await reconciliar(deps(b, fetchFalso({ srv: { [REF1]: { status: 503 } } })));
    expect(r.reservas).toBe(0);
    expect(b.sends[0].entrega_status).toBeNull();
  });

  test("404 conta como 'unknown': espera o limite antes da reserva", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const r = await reconciliar(deps(b, fetchFalso({ srv: { [REF1]: { status: 404 } } })));
    expect(r.reservas).toBe(0);
    expect(b.sends[0].entrega_status).toBe("enviando");
  });

  test("envio simulado (sem UUID): 'aceito_provedor' sem consultar o serviço", async () => {
    const b = bancoFalso([envio("a", "simulated")], { membros: membros(["a"]) });
    const f = fetchFalso();
    const r = await reconciliar(deps(b, f));
    expect(r.finais).toBe(1);
    expect(b.sends[0].entrega_status).toBe("aceito_provedor");
    expect(f.chamadas.length).toBe(0);
  });
});

describe("reserva por e-mail e push", () => {
  test("failed: ambos aceitam → concluída uma única vez, registra canais e alerta honesto", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    const r = await reconciliar(deps(b, f));
    expect(r).toMatchObject({ verificados: 1, reservas: 1, reservasFalhas: 0, falhasRegistro: 0, alertas: 1, segredos: { email: true, push: true } });
    const s = b.sends[0];
    expect(s).toMatchObject({ entrega_status: "falhou", reserva_status: "concluida", reserva_canais: "email,push", reserva_email_status: "enviado", reserva_push_status: "enviado", reserva_tentativas: 1 });
    expect(s.reserva_em).toBeTruthy();
    const email = f.chamadas.find((c) => c.url.endsWith("/send-email"))!;
    expect(JSON.parse(String(email.init?.body))).toMatchObject({ template: "aviso_reserva", to: "ana@x.com", mensagem: "Escala publicada: Missa 7h" });
    expect((email.init?.headers as Record<string, string>)["x-email-secret"]).toBe("segredo");
    const push = f.chamadas.find((c) => c.url.endsWith("/send-push"))!;
    expect(JSON.parse(String(push.init?.body))).toMatchObject({ user_ids: ["u-a"], url: "/portal-membro" });
    expect(b.log.notificacoesInseridas[0]).toMatchObject({ paroquia_id: "p1", tipo: "alerta", apenas_coordenacao: true, titulo: ALERTA_TITULO });

    const f2 = fetchFalso();
    const r2 = await reconciliar(deps(b, f2, depoisDe(120)));
    expect(r2).toMatchObject({ verificados: 0, reservas: 0, alertas: 0 });
    expect(f2.chamadas.length).toBe(0);
  });

  test("falha simultânea de e-mail e push: NÃO conclui, registra cada canal, sem reserva_em e sem alegar reenvio", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1), email: { status: 500 }, push: { status: 502 } });
    const r = await reconciliar(deps(b, f));
    expect(r).toMatchObject({ reservas: 0, reservasPendentes: 1, reservasFalhas: 0, alertas: 0 });
    expect(b.sends[0]).toMatchObject({ reserva_status: "pendente", reserva_email_status: "falhou", reserva_push_status: "falhou", reserva_tentativas: 1, reserva_em: null });
    expect(String(b.sends[0].reserva_erro)).toContain("email: HTTP 500");
    expect(String(b.sends[0].reserva_erro)).toContain("push: HTTP 502");
    expect(b.sends[0].reserva_canais ?? null).toBeNull();
    // nenhum alerta afirmando reenvio
    expect(b.log.notificacoesInseridas.length).toBe(0);
  });

  test("sucesso de apenas um canal (e-mail) conclui com esse canal e o alerta cita o reenvio", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1), push: "erro" });
    const r = await reconciliar(deps(b, f));
    expect(r).toMatchObject({ reservas: 1, reservasPendentes: 0, alertas: 1 });
    expect(b.sends[0]).toMatchObject({ reserva_status: "concluida", reserva_canais: "email", reserva_email_status: "enviado", reserva_push_status: "falhou" });
  });

  test("sucesso de apenas o push conclui; push com sent=0 NÃO conta como aceito", async () => {
    const b = bancoFalso([envio("a", REF1), envio("b", REF2)], { membros: membros(["a", "b"]) });
    // membro a: e-mail falha, push entrega. membro b: e-mail falha, push sem inscrição (sent=0)
    let n = 0;
    const base = fetchFalso({ srv: { ...FALHOU_SRV(REF1), ...FALHOU_SRV(REF2) }, email: { status: 500 } });
    const fn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/send-push")) { n++; return new Response(JSON.stringify(n === 1 ? { sent: 1, failed: 0 } : { sent: 0, failed: 0 }), { status: 200 }); }
      return base.fn(url, init);
    }) as unknown as typeof fetch;
    const r = await reconciliar(deps(b, { ...base, fn }));
    expect(r.reservas).toBe(1);
    expect(b.sends[0]).toMatchObject({ reserva_status: "concluida", reserva_canais: "push" });
    expect(b.sends[1]).toMatchObject({ reserva_status: "pendente", reserva_push_status: "sem_destino", reserva_email_status: "falhou", reserva_em: null });
  });

  test("retry controlado: espera o backoff, tenta de novo e conclui quando um canal volta", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    await reconciliar(deps(b, fetchFalso({ srv: FALHOU_SRV(REF1), email: { status: 500 }, push: { status: 500 } })));
    expect(b.sends[0].reserva_tentativas).toBe(1);

    // 1 min depois: ainda dentro da espera (2 min) → não tenta
    const f1 = fetchFalso();
    await reconciliar(deps(b, f1, depoisDe(1)));
    expect(f1.enviosReserva().length).toBe(0);
    expect(b.sends[0].reserva_tentativas).toBe(1);

    // 3 min depois: tenta de novo e o e-mail já funciona
    const f2 = fetchFalso();
    const r2 = await reconciliar(deps(b, f2, depoisDe(3)));
    expect(r2.reservas).toBe(1);
    expect(b.sends[0]).toMatchObject({ reserva_status: "concluida", reserva_tentativas: 2, reserva_canais: "email,push" });
  });

  test("tentativas esgotadas: vira 'falhou', alerta crítico (sem dizer que reenviou) e não tenta mais", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const ruim = () => fetchFalso({ srv: FALHOU_SRV(REF1), email: { status: 500 }, push: { status: 500 } });
    let min = 0;
    for (let i = 0; i < MAX_TENTATIVAS_RESERVA; i++) {
      min += 100; // sempre além do backoff
      await reconciliar(deps(b, ruim(), depoisDe(min)));
    }
    expect(b.sends[0]).toMatchObject({ reserva_status: "falhou", reserva_tentativas: MAX_TENTATIVAS_RESERVA, reserva_em: null });
    expect(b.log.notificacoesInseridas.map((n) => n.titulo)).toEqual([ALERTA_CRITICO_TITULO]);
    expect(String(b.log.notificacoesInseridas[0].mensagem)).toContain("NÃO foi possível");
    expect(String(b.log.notificacoesInseridas[0].mensagem)).not.toContain("foram reenviados");

    const f = ruim();
    await reconciliar(deps(b, f, depoisDe(min + 500)));
    expect(f.enviosReserva().length).toBe(0);
  });

  test("membro sem e-mail nem push: falha na hora, alerta crítico, sem repetir", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: { "m-a": { nome: "Ana", email: null, auth_user_id: null, paroquias: { nome: "X" } } } });
    const r = await reconciliar(deps(b, fetchFalso({ srv: FALHOU_SRV(REF1) })));
    expect(r).toMatchObject({ reservas: 0, reservasFalhas: 1, alertas: 1 });
    expect(b.sends[0]).toMatchObject({ reserva_status: "falhou", reserva_email_status: "sem_destino", reserva_push_status: "sem_destino", reserva_em: null });
    expect(b.log.notificacoesInseridas[0].titulo).toBe(ALERTA_CRITICO_TITULO);
    const f2 = fetchFalso();
    await reconciliar(deps(b, f2, depoisDe(500)));
    expect(f2.chamadas.length).toBe(0);
  });

  test("segredo ausente no ambiente: não envia, registra 'sem_segredo' e expõe só a presença (sem fallback no banco)", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    // o segredo pode existir só em _push_config, mas send-email/send-push só leem o ambiente:
    // o reconciliador não pode considerá-lo presente nem chamar as funções (evita 401 enganoso).
    const r = await reconciliar(deps(b, f, { getEnv: () => null }));
    expect(r.segredos).toEqual({ email: false, push: false });
    expect(f.enviosReserva().length).toBe(0);
    expect(b.sends[0]).toMatchObject({ reserva_status: "pendente", reserva_email_status: "sem_segredo", reserva_push_status: "sem_segredo" });
    expect(JSON.stringify(r)).not.toContain("segredo\"");
  });

  test("só um dos segredos no ambiente: usa apenas o canal com segredo", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    const r = await reconciliar(deps(b, f, { getEnv: (n: string) => (n === "INTERNAL_EMAIL_SECRET" ? "s" : null) }));
    expect(r.segredos).toEqual({ email: true, push: false });
    expect(f.chamadas.some((c) => c.url.endsWith("/send-push"))).toBe(false);
    expect(b.sends[0]).toMatchObject({ reserva_status: "concluida", reserva_canais: "email", reserva_push_status: "sem_segredo" });
  });
});

describe("falha ao registrar o resultado", () => {
  test("resultado não gravado: conta falhasRegistro, não reenvia no ciclo seguinte (trava + espera)", async () => {
    const b = bancoFalso([envio("a", REF1)], {
      membros: membros(["a"]),
      falhaUpdate: (p) => "reserva_status" in p && p.reserva_status !== "pendente" || "reserva_email_status" in p,
    });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    const r = await reconciliar(deps(b, f));
    expect(r.falhasRegistro).toBe(1);
    expect(f.enviosReserva().length).toBe(2); // enviou uma vez (e-mail + push)
    // linha continua pendente mas com a tentativa registrada e a próxima janela no futuro
    expect(b.sends[0]).toMatchObject({ reserva_status: "pendente", reserva_tentativas: 1 });

    const f2 = fetchFalso();
    await reconciliar(deps(b, f2, depoisDe(1)));
    expect(f2.enviosReserva().length).toBe(0); // não repete dentro da espera
  });

  test("não consegue registrar a tentativa (trava): não envia nada", async () => {
    const b = bancoFalso([envio("a", REF1, { entrega_status: "falhou", reserva_status: "pendente" })], {
      membros: membros(["a"]),
      falhaUpdate: (p) => "reserva_tentativas" in p,
    });
    const f = fetchFalso();
    const r = await reconciliar(deps(b, f));
    expect(r.falhasRegistro).toBe(1);
    expect(f.enviosReserva().length).toBe(0);
    expect(b.sends[0].reserva_tentativas).toBe(0);
  });

  test("5ª tentativa chamou os canais mas o resultado não foi gravado: vira 'incerta' e alerta a coordenação", async () => {
    const b = bancoFalso(
      [envio("a", REF1, { entrega_status: "falhou", reserva_status: "pendente", reserva_tentativas: MAX_TENTATIVAS_RESERVA - 1 })],
      { membros: membros(["a"]), falhaUpdate: (p) => "reserva_email_status" in p },
    );
    const f = fetchFalso();
    const r1 = await reconciliar(deps(b, f));
    expect(r1.falhasRegistro).toBe(1);
    expect(f.enviosReserva().length).toBe(2); // canais chamados na 5ª tentativa
    expect(b.sends[0]).toMatchObject({ reserva_status: "pendente", reserva_tentativas: MAX_TENTATIVAS_RESERVA });
    expect(b.log.notificacoesInseridas.length).toBe(0);

    // dentro da espera: ainda não classifica (a tentativa pode estar em andamento)
    const fEspera = fetchFalso();
    const rEspera = await reconciliar(deps(b, fEspera, depoisDe(10)));
    expect(rEspera.reservasIncertas).toBe(0);

    // passada a espera (60 min): marca como incerta, não reenvia e alerta
    const f2 = fetchFalso();
    const r2 = await reconciliar(deps(b, f2, depoisDe(61)));
    expect(f2.enviosReserva().length).toBe(0);
    expect(r2).toMatchObject({ reservasIncertas: 1, alertas: 1, reservas: 0 });
    expect(b.sends[0].reserva_status).toBe("incerta");
    expect(b.sends[0].reserva_em).toBeNull();
    expect(b.log.notificacoesInseridas.map((n) => n.titulo)).toEqual([ALERTA_INCERTO_TITULO]);
    expect(String(b.log.notificacoesInseridas[0].mensagem)).toContain("Não se sabe");

    // idempotente: segunda execução não repete marcação nem alerta
    const r3 = await reconciliar(deps(b, fetchFalso(), depoisDe(200)));
    expect(r3).toMatchObject({ reservasIncertas: 0, alertas: 0 });
  });

  test("recuperação: falha ao marcar 'incerta' é contada e repetida na execução seguinte", async () => {
    let falhar = true;
    const b = bancoFalso(
      [envio("a", REF1, { entrega_status: "falhou", reserva_status: "pendente", reserva_tentativas: MAX_TENTATIVAS_RESERVA, reserva_proxima_em: iso(60_000) })],
      { membros: membros(["a"]), falhaUpdate: (p) => p.reserva_status === "incerta" && falhar },
    );
    const r1 = await reconciliar(deps(b, fetchFalso()));
    expect(r1).toMatchObject({ reservasIncertas: 0, falhasRegistro: 1 });
    expect(b.sends[0].reserva_status).toBe("pendente");
    falhar = false;
    const r2 = await reconciliar(deps(b, fetchFalso()));
    expect(r2).toMatchObject({ reservasIncertas: 1, alertas: 1 });
  });

  test("falha ao gravar o estado da entrega: conta falhasRegistro e não inicia a reserva", async () => {
    const b = bancoFalso([envio("a", REF1)], { membros: membros(["a"]), falhaUpdate: (p) => "entrega_status" in p });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    const r = await reconciliar(deps(b, f));
    expect(r.falhasRegistro).toBe(1);
    expect(f.enviosReserva().length).toBe(0);
  });
});

describe("alertas e casos gerais", () => {
  test("alerta não se repete dentro de 6 horas", async () => {
    const b = bancoFalso([envio("a", REF1), envio("b", REF2)], {
      membros: membros(["a", "b"]),
      notificacoes: [{ paroquia_id: "p1", titulo: ALERTA_TITULO, created_at: iso(60 * 60_000) }],
    });
    const r = await reconciliar(deps(b, fetchFalso({ srv: { ...FALHOU_SRV(REF1), [REF2]: { status: 200, body: { status: "expired" } } } })));
    expect(r.reservas).toBe(2);
    expect(r.alertas).toBe(0);
  });

  test("sem NOTIFICATION_SRV: ainda processa reservas já pendentes", async () => {
    const b = bancoFalso([envio("a", REF1, { entrega_status: "falhou", reserva_status: "pendente" })], { membros: membros(["a"]) });
    const r = await reconciliar(deps(b, fetchFalso(), { srvUrl: "", srvKey: "" }));
    expect(r.verificados).toBe(0);
    expect(r.reservas).toBe(1);
  });

  test("mensagem não guardada (envio antigo): usa texto genérico", async () => {
    const b = bancoFalso([envio("a", REF1, { mensagem: null })], { membros: membros(["a"]) });
    const f = fetchFalso({ srv: FALHOU_SRV(REF1) });
    await reconciliar(deps(b, f));
    const email = f.chamadas.find((c) => c.url.endsWith("/send-email"))!;
    expect(JSON.parse(String(email.init?.body)).mensagem).toContain("novo aviso");
  });
});
