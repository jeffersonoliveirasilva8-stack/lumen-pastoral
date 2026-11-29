// @ts-ignore
import { describe, it, expect } from "vitest";
import {
  disponibilidadeValidaEm,
  disponibilidadeExpirada,
  bloqueiosOptInCelebracao,
  indexarDisponibilidades,
  type DisponibilidadeMissa,
  type MissaOptIn,
} from "./disponibilidade-missa";

// 2026-12-07 é segunda-feira
const SEG_6H: MissaOptIn = { id: "seg6", dia_semana: 1, hora_inicio: "06:00:00", exige_disponibilidade: true };
const SEG_20H: MissaOptIn = { id: "seg20", dia_semana: 1, hora_inicio: "20:00:00", exige_disponibilidade: false };
const MISSAS = [SEG_6H, SEG_20H];

const disps: DisponibilidadeMissa[] = [
  { membro_id: "ana", missa_padrao_id: "seg6", vigencia: "sem_fim", data_inicio: "2026-12-01", data_fim: null },
  { membro_id: "estudante", missa_padrao_id: "seg6", vigencia: "ferias", data_inicio: "2026-12-01", data_fim: "2027-01-31" },
];
const idx = indexarDisponibilidades(disps);
const TODOS = ["ana", "estudante", "beto"];

describe("disponibilidadeValidaEm", () => {
  it("sem_fim vale a partir do início, sem término", () => {
    expect(disponibilidadeValidaEm(disps[0], "2026-11-30")).toBe(false);
    expect(disponibilidadeValidaEm(disps[0], "2026-12-01")).toBe(true);
    expect(disponibilidadeValidaEm(disps[0], "2030-06-01")).toBe(true);
  });
  it("ferias vale só dentro do período (inclusive)", () => {
    expect(disponibilidadeValidaEm(disps[1], "2027-01-31")).toBe(true);
    expect(disponibilidadeValidaEm(disps[1], "2027-02-01")).toBe(false);
  });
  it("ferias expirada", () => {
    expect(disponibilidadeExpirada(disps[1], "2027-02-01")).toBe(true);
    expect(disponibilidadeExpirada(disps[0], "2099-01-01")).toBe(false);
  });
});

describe("bloqueiosOptInCelebracao", () => {
  it("na missa das 6h bloqueia quem não respondeu", () => {
    const b = bloqueiosOptInCelebracao(MISSAS, "2026-12-07", "06:00", TODOS, idx);
    expect(b.map((x) => x.membro_id).sort()).toEqual(["beto"]);
  });
  it("depois das férias o estudante também é bloqueado", () => {
    const b = bloqueiosOptInCelebracao(MISSAS, "2027-02-08", "06:00", TODOS, idx);
    expect(b.map((x) => x.membro_id).sort()).toEqual(["beto", "estudante"]);
  });
  it("missa comum (20h) não bloqueia ninguém", () => {
    expect(bloqueiosOptInCelebracao(MISSAS, "2026-12-07", "20:00", TODOS, idx)).toEqual([]);
  });
  it("sem horário não assume que é a missa das 6h", () => {
    expect(bloqueiosOptInCelebracao(MISSAS, "2026-12-07", null, TODOS, idx)).toEqual([]);
  });
  it("usa a missa padrão de origem quando informada", () => {
    expect(bloqueiosOptInCelebracao(MISSAS, "2026-12-07", null, TODOS, idx, "seg6").length).toBe(1);
    expect(bloqueiosOptInCelebracao(MISSAS, "2026-12-07", "06:00", TODOS, idx, "seg20")).toEqual([]);
  });
});
