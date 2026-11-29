// @ts-expect-error vitest não está instalado como dependência; os testes rodam com bun test
import { describe, it, expect } from "vitest";
import {
  expandirDatas,
  statusExibicao,
  sugerirTipoMissaAtilio,
  montarMatriz,
  diaDaSemana,
  linhasCsv,
  datasRecorrentes,
  dataComDia,
  ehDiaSemanaReferencia,
  type PainelDestinatario,
  type PainelResposta,
} from "./consulta-disponibilidade";

describe("expandirDatas", () => {
  it("período com dias da semana (6h de segunda a sábado)", () => {
    // 2026-12-07 é segunda; 2026-12-13 é domingo
    const r = expandirDatas({
      inicio: "2026-12-07",
      fim: "2026-12-13",
      diasSemana: [1, 2, 3, 4, 5, 6],
      extras: [],
      excluidas: [],
    });
    expect(r).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
  });
  it("exclui uma data dentro do período", () => {
    const r = expandirDatas({
      inicio: "2026-12-07",
      fim: "2026-12-13",
      diasSemana: [1, 2, 3],
      extras: [],
      excluidas: ["2026-12-08"],
    });
    expect(r).toEqual(["2026-12-07", "2026-12-09"]);
  });
  it("datas específicas, sem período, ordenadas e sem repetição", () => {
    const r = expandirDatas({
      diasSemana: [],
      extras: ["2026-12-25", "2026-12-24", "2026-12-25"],
      excluidas: [],
    });
    expect(r).toEqual(["2026-12-24", "2026-12-25"]);
  });
  it("datas avulsas somam ao período e podem ser excluídas", () => {
    const r = expandirDatas({
      inicio: "2026-12-07",
      fim: "2026-12-07",
      diasSemana: [1],
      extras: ["2026-12-20", "2026-12-21"],
      excluidas: ["2026-12-21"],
    });
    expect(r).toEqual(["2026-12-07", "2026-12-20"]);
  });
  it("período invertido ou sem dias da semana não gera datas", () => {
    expect(
      expandirDatas({
        inicio: "2026-12-10",
        fim: "2026-12-01",
        diasSemana: [1],
        extras: [],
        excluidas: [],
      }),
    ).toEqual([]);
    expect(
      expandirDatas({
        inicio: "2026-12-01",
        fim: "2026-12-10",
        diasSemana: [],
        extras: [],
        excluidas: [],
      }),
    ).toEqual([]);
  });
  it("atravessa a virada de mês e ano", () => {
    // 28/12/2026 e 04/01/2027 são segundas-feiras
    const r = expandirDatas({
      inicio: "2026-12-28",
      fim: "2027-01-04",
      diasSemana: [1],
      extras: [],
      excluidas: [],
    });
    expect(r).toEqual(["2026-12-28", "2027-01-04"]);
  });
  it("diaDaSemana independe do fuso", () => {
    expect(diaDaSemana("2026-12-07")).toBe(1);
    expect(diaDaSemana("2026-12-13")).toBe(0);
  });
});

describe("statusExibicao", () => {
  const prazo = "2026-12-01T12:00:00Z";
  it("aberta dentro do prazo", () => {
    expect(
      statusExibicao(
        { status: "aberta", prazo_resposta: prazo },
        new Date("2026-12-01T11:59:00Z"),
      ),
    ).toBe("aberta");
  });
  it("aberta com prazo vencido bloqueia", () => {
    expect(
      statusExibicao(
        { status: "aberta", prazo_resposta: prazo },
        new Date("2026-12-01T12:01:00Z"),
      ),
    ).toBe("prazo_encerrado");
  });
  it("encerrada e rascunho não mudam", () => {
    expect(
      statusExibicao(
        { status: "encerrada", prazo_resposta: prazo },
        new Date("2020-01-01"),
      ),
    ).toBe("encerrada");
    expect(
      statusExibicao(
        { status: "rascunho", prazo_resposta: prazo },
        new Date("2030-01-01"),
      ),
    ).toBe("rascunho");
  });
});

describe("sugerirTipoMissaAtilio", () => {
  it("acha 'Atilio' com ou sem acento, sem confundir com Etílio", () => {
    const tipos = [
      { id: "1", nome: "Missa comum" },
      { id: "2", nome: "Missa Pe. Atílio" },
      { id: "3", nome: "Missa Pe. Etílio" },
    ];
    expect(sugerirTipoMissaAtilio(tipos)?.id).toBe("2");
    expect(
      sugerirTipoMissaAtilio([{ id: "9", nome: "Padre ATILIO" }])?.id,
    ).toBe("9");
    expect(
      sugerirTipoMissaAtilio([{ id: "3", nome: "Missa Pe. Etílio" }]),
    ).toBeUndefined();
  });
});

describe("montarMatriz", () => {
  const ana: PainelDestinatario = {
    membro_id: "ana",
    nome: "Ana",
    ministerio_ids: ["aco", "cer"],
    respondido_em: "x",
    observacao: null,
  };
  const beto: PainelDestinatario = {
    membro_id: "beto",
    nome: "Beto",
    ministerio_ids: ["aco"],
    respondido_em: null,
    observacao: null,
  };
  const resp: PainelResposta[] = [
    {
      membro_id: "ana",
      data: "2026-12-07",
      ministerio_id: "aco",
      disponivel: true,
    },
    {
      membro_id: "ana",
      data: "2026-12-07",
      ministerio_id: "cer",
      disponivel: false,
    },
  ];
  const m = montarMatriz(["2026-12-07"], ["aco", "cer"], [ana, beto], resp);
  it("separa sim, não e sem resposta por função", () => {
    expect(m["2026-12-07"].aco.sim.map((x) => x.nome)).toEqual(["Ana"]);
    expect(m["2026-12-07"].aco.semResposta.map((x) => x.nome)).toEqual([
      "Beto",
    ]);
    expect(m["2026-12-07"].cer.nao.map((x) => x.nome)).toEqual(["Ana"]);
  });
  it("não conta quem não exerce a função", () => {
    expect(m["2026-12-07"].cer.semResposta).toEqual([]);
  });
  it("gera linhas de CSV", () => {
    const l = linhasCsv(
      ["2026-12-07"],
      [{ ministerio_id: "aco", nome: "Acólito" }],
      m,
    );
    expect(l[1]).toEqual([
      "07/12/2026",
      "Segunda-feira",
      "Acólito",
      "Ana",
      "Pode",
    ]);
    expect(l.length).toBe(3);
  });
});

describe("consulta recorrente (sem data final)", () => {
  it("seg a sáb viram as datas de referência ordenadas", () => {
    expect(datasRecorrentes([6, 1, 2, 3, 4, 5])).toEqual([
      "2001-01-01",
      "2001-01-02",
      "2001-01-03",
      "2001-01-04",
      "2001-01-05",
      "2001-01-06",
    ]);
    expect(datasRecorrentes([0])).toEqual(["2001-01-07"]);
    expect(datasRecorrentes([])).toEqual([]);
  });
  it("rotula como dia da semana e não como data", () => {
    expect(dataComDia("2001-01-01")).toBe("Segunda-feira");
    expect(dataComDia("2001-01-07")).toBe("Domingo");
    expect(dataComDia("2026-12-07")).toBe("Seg 07/12");
    expect(ehDiaSemanaReferencia("2001-01-08")).toBe(false);
  });
  it("CSV marca 'toda semana' nas datas de referência", () => {
    const ana: PainelDestinatario = {
      membro_id: "ana",
      nome: "Ana",
      ministerio_ids: ["a"],
      respondido_em: "x",
      observacao: null,
    };
    const m = montarMatriz(
      ["2001-01-01"],
      ["a"],
      [ana],
      [
        {
          membro_id: "ana",
          data: "2001-01-01",
          ministerio_id: "a",
          disponivel: true,
        },
      ],
    );
    const l = linhasCsv(["2001-01-01"], [{ ministerio_id: "a", nome: "A" }], m);
    expect(l[1][0]).toBe("toda semana");
    expect(l[1][1]).toBe("Segunda-feira");
  });
});
