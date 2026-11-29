import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { format } from "date-fns";
import {
  Loader2,
  Sun,
  Download,
  Search,
  GraduationCap,
  Infinity as InfinityIcon,
  Settings,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSetPageTabs } from "@/contexts/page-tabs";
import {
  DIA_SEMANA_LONGO,
  disponibilidadeValidaEm,
  disponibilidadeExpirada,
  type VigenciaDisponibilidade,
} from "@/lib/disponibilidade-missa";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute("/_authenticated/escalas-disponibilidade")(
  {
    component: DisponibilidadeMissasPage,
    head: () => ({ meta: [{ title: "Disponibilidade — Lumen Pastoral" }] }),
  },
);

type MissaOptIn = {
  id: string;
  nome: string;
  dia_semana: number;
  hora_inicio: string | null;
};
type Linha = {
  membro_id: string;
  membro_nome: string;
  missa_padrao_id: string;
  vigencia: VigenciaDisponibilidade;
  data_inicio: string;
  data_fim: string | null;
  observacao: string | null;
  updated_at: string;
};

const DIA_CURTO = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const fmt = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
const horaLabel = (h: string | null) =>
  h
    ? `${Number(h.slice(0, 2))}h${h.slice(3, 5) !== "00" ? h.slice(3, 5) : ""}`
    : "";

function DisponibilidadeMissasPage() {
  const { profile } = useAuth();
  const paroquiaId = profile?.paroquia_id ?? null;
  const [dataRef, setDataRef] = useState(() =>
    format(new Date(), "yyyy-MM-dd"),
  );
  const [busca, setBusca] = useState("");

  useSetPageTabs([
    { label: "Planejamento", to: "/escalas", isActive: false },
    {
      label: "Disponibilidade",
      to: "/escalas-disponibilidade",
      isActive: true,
    },
    { label: "Relatórios", to: "/relatorios-equilibrio", isActive: false },
  ]);

  const { data: missas = [], isLoading: loadingMissas } = useQuery<
    MissaOptIn[]
  >({
    queryKey: ["missas-opt-in", paroquiaId],
    enabled: !!paroquiaId,
    queryFn: async () => {
      const { data, error } = await anyDb
        .from("missas_padrao")
        .select("id, nome, dia_semana, hora_inicio")
        .eq("paroquia_id", paroquiaId)
        .eq("ativo", true)
        .eq("exige_disponibilidade", true)
        .order("hora_inicio")
        .order("dia_semana");
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: linhas = [], isLoading: loadingLinhas } = useQuery<Linha[]>({
    queryKey: ["coord-disponibilidades-missa", paroquiaId],
    enabled: !!paroquiaId,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc(
        "coord_get_disponibilidades_missa",
        { p_paroquia_id: paroquiaId },
      );
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: membrosAtivos = [] } = useQuery<{ id: string; nome: string }[]>(
    {
      queryKey: ["membros-ativos-nomes", paroquiaId],
      enabled: !!paroquiaId,
      queryFn: async () => {
        const { data } = await anyDb
          .from("membros")
          .select("id, nome")
          .eq("paroquia_id", paroquiaId)
          .eq("ativo", true)
          .order("nome");
        return data ?? [];
      },
    },
  );

  // membro → (missa → linha)
  const porMembro = useMemo(() => {
    const map = new Map<
      string,
      { nome: string; respostas: Record<string, Linha>; obs: string | null }
    >();
    for (const l of linhas) {
      if (!map.has(l.membro_id))
        map.set(l.membro_id, { nome: l.membro_nome, respostas: {}, obs: null });
      const e = map.get(l.membro_id)!;
      e.respostas[l.missa_padrao_id] = l;
      if (l.observacao) e.obs = l.observacao;
    }
    return [...map.entries()]
      .map(([id, v]) => ({ id, ...v }))
      .filter(
        (m) => !busca || m.nome.toLowerCase().includes(busca.toLowerCase()),
      )
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [linhas, busca]);

  const disponiveisPorMissa = useMemo(() => {
    const c: Record<string, number> = {};
    for (const l of linhas)
      if (disponibilidadeValidaEm(l, dataRef))
        c[l.missa_padrao_id] = (c[l.missa_padrao_id] ?? 0) + 1;
    return c;
  }, [linhas, dataRef]);

  const semResposta = useMemo(() => {
    const responderam = new Set(linhas.map((l) => l.membro_id));
    return membrosAtivos.filter((m) => !responderam.has(m.id));
  }, [linhas, membrosAtivos]);

  function exportarCSV() {
    const header = [
      "Membro",
      ...missas.map(
        (m) => `${DIA_CURTO[m.dia_semana]} ${horaLabel(m.hora_inicio)}`,
      ),
      "Observação",
    ];
    const rows = porMembro.map((m) => [
      m.nome,
      ...missas.map((mp) => {
        const r = m.respostas[mp.id];
        if (!r) return "";
        return r.vigencia === "ferias"
          ? `Férias ${fmt(r.data_inicio)}-${fmt(r.data_fim!)}`
          : `Sim (desde ${fmt(r.data_inicio)})`;
      }),
      m.obs ?? "",
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";"))
      .join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `disponibilidade-${format(new Date(), "yyyyMMdd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const loading = loadingMissas || loadingLinhas;

  return (
    <div className="p-4 sm:p-6 lg:p-10 max-w-6xl mx-auto pb-28 space-y-5">
      <div className="page-header mt-4">
        <div>
          <h1 className="page-header-title">Disponibilidade</h1>
          <p className="page-header-sub">
            Respostas dos membros para as missas que só escalam quem declarou
            disponibilidade (ex.: missa das 6h). O gerador de escalas já usa
            estas respostas.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="rounded-xl h-9"
          onClick={exportarCSV}
          disabled={porMembro.length === 0}
        >
          <Download className="h-4 w-4 mr-1" /> CSV
        </Button>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : missas.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-6 text-sm text-muted-foreground space-y-2">
          <p>
            Nenhuma missa padrão está marcada para escalar por disponibilidade.
          </p>
          <Link
            to="/configuracoes/paroquia"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <Settings className="h-4 w-4" /> Ativar em Configuração › Missas
            Padrão
          </Link>
        </div>
      ) : (
        <>
          {/* Resumo por dia na data de referência */}
          <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-medium flex items-center gap-2">
                <Sun className="h-4 w-4 text-amber-500" /> Disponíveis em
              </p>
              <Input
                type="date"
                value={dataRef}
                onChange={(e) =>
                  setDataRef(e.target.value || format(new Date(), "yyyy-MM-dd"))
                }
                className="w-44 h-9"
              />
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {missas.map((m) => (
                <div
                  key={m.id}
                  className="rounded-xl bg-muted/40 px-3 py-2 text-center"
                >
                  <p className="text-xs text-muted-foreground">
                    {DIA_CURTO[m.dia_semana]} {horaLabel(m.hora_inicio)}
                  </p>
                  <p className="text-xl font-semibold">
                    {disponiveisPorMissa[m.id] ?? 0}
                  </p>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Quantos membros têm resposta válida na data escolhida (respostas
              "só nas férias" fora do período não contam).
            </p>
          </div>

          {/* Tabela */}
          <div className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b border-border flex items-center gap-2">
              <Search className="h-4 w-4 text-muted-foreground" />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar membro…"
                className="h-8 border-0 shadow-none focus-visible:ring-0 px-0"
              />
              <span className="text-xs text-muted-foreground shrink-0">
                {porMembro.length} responderam
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2 sticky left-0 bg-muted/40">
                      Membro
                    </th>
                    {missas.map((m) => (
                      <th
                        key={m.id}
                        className="font-medium px-2 py-2 text-center whitespace-nowrap"
                        title={m.nome}
                      >
                        {DIA_CURTO[m.dia_semana]} {horaLabel(m.hora_inicio)}
                      </th>
                    ))}
                    <th className="text-left font-medium px-4 py-2">
                      Observação
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {porMembro.length === 0 ? (
                    <tr>
                      <td
                        colSpan={missas.length + 2}
                        className="px-4 py-8 text-center text-muted-foreground"
                      >
                        Ninguém respondeu ainda.
                      </td>
                    </tr>
                  ) : (
                    porMembro.map((m) => (
                      <tr key={m.id} className="border-t border-border">
                        <td className="px-4 py-2 font-medium whitespace-nowrap sticky left-0 bg-card">
                          {m.nome}
                        </td>
                        {missas.map((mp) => {
                          const r = m.respostas[mp.id];
                          if (!r)
                            return (
                              <td
                                key={mp.id}
                                className="px-2 py-2 text-center text-muted-foreground/40"
                              >
                                —
                              </td>
                            );
                          const valida = disponibilidadeValidaEm(r, dataRef);
                          const expirada = disponibilidadeExpirada(
                            r,
                            format(new Date(), "yyyy-MM-dd"),
                          );
                          return (
                            <td key={mp.id} className="px-2 py-2 text-center">
                              {r.vigencia === "ferias" ? (
                                <span
                                  title={`Só nas férias: ${fmt(r.data_inicio)} a ${fmt(r.data_fim!)}`}
                                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] border ${expirada ? "line-through text-muted-foreground border-border" : valida ? "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" : "text-amber-700 border-amber-200"}`}
                                >
                                  <GraduationCap className="h-3 w-3" /> até{" "}
                                  {fmt(r.data_fim!)}
                                </span>
                              ) : (
                                <span
                                  title={`Sem data de término, desde ${fmt(r.data_inicio)}`}
                                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] border ${valida ? "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" : "text-emerald-700 border-emerald-200"}`}
                                >
                                  <InfinityIcon className="h-3 w-3" />{" "}
                                  {valida
                                    ? "sim"
                                    : `a partir de ${fmt(r.data_inicio)}`}
                                </span>
                              )}
                            </td>
                          );
                        })}
                        <td
                          className="px-4 py-2 text-xs text-muted-foreground max-w-[220px] truncate"
                          title={m.obs ?? ""}
                        >
                          {m.obs ?? ""}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <details className="rounded-2xl border border-border bg-card p-4">
            <summary className="text-sm font-medium cursor-pointer">
              {semResposta.length} membros ativos ainda não responderam
            </summary>
            <p className="text-xs text-muted-foreground mt-2">
              Inclui quem abriu o formulário e informou que não consegue servir
              em nenhum dia. Quem não respondeu não é escalado nessas missas.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {semResposta.map((m) => (
                <span
                  key={m.id}
                  className="text-xs rounded-full bg-muted px-2.5 py-1"
                >
                  {m.nome}
                </span>
              ))}
            </div>
          </details>

          <p className="text-xs text-muted-foreground">
            Legenda: <span className="text-emerald-700">∞ sim</span> = sem data
            de término · <span className="text-amber-700">🎓 até dd/mm</span> =
            só durante as férias (riscado quando o período já acabou).
          </p>
        </>
      )}
    </div>
  );
}
