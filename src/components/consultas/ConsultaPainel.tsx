import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft,
  CalendarPlus,
  Download,
  Loader2,
  Lock,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ROTULO_STATUS,
  dataComDia,
  linhasCsv,
  montarMatriz,
  statusExibicao,
  type PainelDestinatario,
  type PainelResposta,
  type StatusConsulta,
} from "@/lib/consulta-disponibilidade";
import type { ConsultaEdicao } from "./ConsultaForm";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

type Painel = {
  consulta: {
    id: string;
    titulo: string;
    descricao: string | null;
    status: StatusConsulta;
    aceita_respostas: boolean;
    tipo_missa_id: string | null;
    tipo_missa_nome: string | null;
    hora_inicio: string;
    hora_fim: string | null;
    local: string | null;
    prazo_resposta: string;
    publico: "todos" | "grupos";
    recorrente?: boolean;
    filtro_ministerio_ids: string[];
    filtro_atuacao_ids: string[];
    publicada_em: string | null;
    encerrada_em: string | null;
  };
  datas: string[];
  funcoes: { ministerio_id: string; nome: string; quantidade: number }[];
  destinatarios: PainelDestinatario[];
  respostas: PainelResposta[];
};

const COR_STATUS: Record<string, string> = {
  rascunho: "bg-muted text-muted-foreground border-border",
  aberta: "bg-emerald-100 text-emerald-800 border-emerald-200",
  prazo_encerrado: "bg-amber-100 text-amber-800 border-amber-200",
  encerrada: "bg-slate-200 text-slate-700 border-slate-300",
};

function baixarCsv(nome: string, linhas: (string | number)[][]) {
  const csv = linhas
    .map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}

export function ConsultaPainel({
  consultaId,
  paroquiaId,
  onVoltar,
  onEditar,
}: {
  consultaId: string;
  paroquiaId: string;
  onVoltar: () => void;
  onEditar: (c: ConsultaEdicao) => void;
}) {
  const qc = useQueryClient();
  const [aba, setAba] = useState<"matriz" | "membros">("matriz");
  const [celula, setCelula] = useState<{ data: string; mid: string } | null>(
    null,
  );
  const [confirmar, setConfirmar] = useState<
    "encerrar" | "excluir" | "publicar" | "vincular" | null
  >(null);

  const {
    data: painel,
    isLoading,
    error,
  } = useQuery<Painel>({
    queryKey: ["cons-painel", consultaId],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("coord_get_painel_consulta", {
        p_consulta_id: consultaId,
      });
      if (error) throw error;
      return data as Painel;
    },
  });

  const matriz = useMemo(
    () =>
      painel
        ? montarMatriz(
            painel.datas,
            painel.funcoes.map((f) => f.ministerio_id),
            painel.destinatarios,
            painel.respostas,
          )
        : {},
    [painel],
  );

  const acao = useMutation({
    mutationFn: async (
      tipo: "encerrar" | "excluir" | "publicar" | "vincular",
    ) => {
      const fn = {
        encerrar: "coord_encerrar_consulta",
        excluir: "coord_excluir_consulta",
        publicar: "coord_publicar_consulta",
        vincular: "coord_vincular_consulta_missas_padrao",
      }[tipo];
      const { error } = await anyDb.rpc(fn, { p_consulta_id: consultaId });
      if (error) throw error;
      return tipo;
    },
    onSuccess: (tipo) => {
      qc.invalidateQueries({ queryKey: ["cons-lista", paroquiaId] });
      qc.invalidateQueries({ queryKey: ["cons-painel", consultaId] });
      setConfirmar(null);
      if (tipo === "excluir") {
        toast.success("Rascunho excluído.");
        onVoltar();
      } else
        toast.success(
          tipo === "encerrar"
            ? "Consulta encerrada. Novas respostas estão bloqueadas."
            : tipo === "vincular"
              ? "Missas Padrão atualizadas e respostas aplicadas à disponibilidade dos membros."
              : "Consulta publicada. Os membros foram notificados.",
        );
    },
    onError: (e: Error) => {
      setConfirmar(null);
      toast.error(e.message);
    },
  });

  if (isLoading)
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  if (error || !painel) {
    return (
      <div className="space-y-3">
        <Button variant="ghost" size="sm" onClick={onVoltar}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Voltar
        </Button>
        <p className="text-sm text-destructive">
          Não foi possível carregar a consulta.
        </p>
      </div>
    );
  }

  const c = painel.consulta;
  const st = statusExibicao(c);
  const responderam = painel.destinatarios.filter(
    (d) => d.respondido_em,
  ).length;
  const total = painel.destinatarios.length;
  const nomeFuncao = (id: string) =>
    painel.funcoes.find((f) => f.ministerio_id === id)?.nome ?? "—";
  const sel = celula ? matriz[celula.data]?.[celula.mid] : null;

  function paraEdicao(): ConsultaEdicao {
    return {
      id: c.id,
      status: c.status,
      titulo: c.titulo,
      descricao: c.descricao,
      tipo_missa_id: c.tipo_missa_id,
      hora_inicio: c.hora_inicio,
      hora_fim: c.hora_fim,
      local: c.local,
      prazo_resposta: c.prazo_resposta,
      publico: c.publico,
      filtro_ministerio_ids: c.filtro_ministerio_ids,
      filtro_atuacao_ids: c.filtro_atuacao_ids,
      datas: painel!.datas,
      recorrente: !!c.recorrente,
      funcoes: painel!.funcoes.map((f) => ({
        ministerio_id: f.ministerio_id,
        quantidade: f.quantidade,
      })),
    };
  }

  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" onClick={onVoltar}>
        <ArrowLeft className="h-4 w-4 mr-1" /> Todas as consultas
      </Button>

      <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-serif text-2xl">{c.titulo}</h2>
              <span
                className={`text-xs rounded-full border px-2 py-0.5 ${COR_STATUS[st]}`}
              >
                {ROTULO_STATUS[st]}
              </span>
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              {c.hora_inicio.slice(0, 5)}
              {c.hora_fim ? `–${c.hora_fim.slice(0, 5)}` : ""}
              {c.tipo_missa_nome ? ` · ${c.tipo_missa_nome}` : ""}
              {c.local ? ` · ${c.local}` : ""}
              {" · prazo "}
              {format(new Date(c.prazo_resposta), "dd/MM 'às' HH:mm")}
            </p>
            {c.descricao && <p className="text-sm mt-2">{c.descricao}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {c.status !== "encerrada" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onEditar(paraEdicao())}
              >
                <Pencil className="h-4 w-4 mr-1" /> Editar
              </Button>
            )}
            {c.status === "rascunho" && (
              <>
                <Button size="sm" onClick={() => setConfirmar("publicar")}>
                  <Send className="h-4 w-4 mr-1" /> Publicar
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmar("excluir")}
                >
                  <Trash2 className="h-4 w-4 mr-1" /> Excluir
                </Button>
              </>
            )}
            {c.status === "aberta" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmar("encerrar")}
              >
                <Lock className="h-4 w-4 mr-1" /> Encerrar
              </Button>
            )}
            {c.recorrente && c.status !== "rascunho" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmar("vincular")}
              >
                <CalendarPlus className="h-4 w-4 mr-1" /> Sincronizar Missas
                Padrão
              </Button>
            )}
            {c.status !== "rascunho" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  baixarCsv(
                    `consulta-${format(new Date(), "yyyyMMdd")}.csv`,
                    linhasCsv(painel.datas, painel.funcoes, matriz),
                  )
                }
              >
                <Download className="h-4 w-4 mr-1" /> CSV
              </Button>
            )}
          </div>
        </div>

        {c.status !== "rascunho" && (
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-muted/40 py-2">
              <p className="text-xl font-semibold">{total}</p>
              <p className="text-xs text-muted-foreground">receberam</p>
            </div>
            <div className="rounded-xl bg-muted/40 py-2">
              <p className="text-xl font-semibold">{responderam}</p>
              <p className="text-xs text-muted-foreground">responderam</p>
            </div>
            <div className="rounded-xl bg-muted/40 py-2">
              <p className="text-xl font-semibold">{total - responderam}</p>
              <p className="text-xs text-muted-foreground">sem resposta</p>
            </div>
          </div>
        )}
        {st === "prazo_encerrado" && (
          <p className="text-xs text-amber-700">
            O prazo passou: novas respostas já estão bloqueadas. Você pode
            encerrar a consulta para deixá-la como concluída.
          </p>
        )}
      </div>

      {c.status === "rascunho" ? (
        <div className="rounded-2xl border border-border bg-card p-5 text-sm space-y-2">
          <p>
            <strong>
              {c.recorrente ? "Dias da semana (sem data final):" : "Datas:"}
            </strong>{" "}
            {painel.datas.map(dataComDia).join(", ")}
          </p>
          <p>
            <strong>Funções:</strong>{" "}
            {painel.funcoes
              .map((f) => `${f.nome} (${f.quantidade})`)
              .join(", ")}
          </p>
          <p className="text-muted-foreground">
            Ainda não foi enviada. Ao publicar, a lista de destinatários é
            congelada e todos são notificados no portal.
          </p>
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            {(["matriz", "membros"] as const).map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => setAba(a)}
                className={`rounded-full border px-4 py-1.5 text-sm ${aba === a ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}
              >
                {a === "matriz" ? "Por data e função" : "Por membro"}
              </button>
            ))}
          </div>

          {aba === "matriz" ? (
            <div className="space-y-3">
              <div className="rounded-2xl border border-border bg-card overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left font-medium px-4 py-2 sticky left-0 bg-muted/40">
                        {c.recorrente ? "Dia da semana" : "Data"}
                      </th>
                      {painel.funcoes.map((f) => (
                        <th
                          key={f.ministerio_id}
                          className="font-medium px-3 py-2 text-center whitespace-nowrap"
                        >
                          {f.nome}{" "}
                          <span className="opacity-60">({f.quantidade})</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {painel.datas.map((d) => (
                      <tr key={d} className="border-t border-border">
                        <td className="px-4 py-2 font-medium whitespace-nowrap sticky left-0 bg-card">
                          {dataComDia(d)}
                        </td>
                        {painel.funcoes.map((f) => {
                          const cel = matriz[d]?.[f.ministerio_id];
                          const ativo =
                            celula?.data === d &&
                            celula.mid === f.ministerio_id;
                          const suficiente =
                            (cel?.sim.length ?? 0) >= f.quantidade;
                          return (
                            <td
                              key={f.ministerio_id}
                              className="px-2 py-1.5 text-center"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setCelula(
                                    ativo
                                      ? null
                                      : { data: d, mid: f.ministerio_id },
                                  )
                                }
                                className={`w-full rounded-lg border px-2 py-1 text-xs leading-tight ${ativo ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted/50"}`}
                              >
                                <span
                                  className={`block text-base font-semibold ${suficiente ? "text-emerald-700" : "text-amber-700"}`}
                                >
                                  {cel?.sim.length ?? 0} sim
                                </span>
                                <span className="text-muted-foreground">
                                  {cel?.nao.length ?? 0} não ·{" "}
                                  {cel?.semResposta.length ?? 0} s/ resp.
                                </span>
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {celula && sel && (
                <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
                  <p className="text-sm font-medium">
                    {dataComDia(celula.data)} · {nomeFuncao(celula.mid)}
                  </p>
                  {(
                    [
                      ["Podem", sel.sim, "text-emerald-700"],
                      ["Não podem", sel.nao, "text-rose-700"],
                      [
                        "Sem resposta",
                        sel.semResposta,
                        "text-muted-foreground",
                      ],
                    ] as const
                  ).map(([rot, lista, cor]) => (
                    <div key={rot}>
                      <p className={`text-xs font-medium ${cor}`}>
                        {rot} ({lista.length})
                      </p>
                      <div className="flex flex-wrap gap-1.5 mt-1">
                        {lista.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            —
                          </span>
                        ) : (
                          lista.map((m) => (
                            <span
                              key={m.membro_id}
                              className="text-xs rounded-full bg-muted px-2.5 py-1"
                            >
                              {m.nome}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                As respostas são só um levantamento: nada é escalado
                automaticamente. Use estas informações para montar a escala em
                Escalas.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Membro</th>
                    <th className="text-left font-medium px-3 py-2">Funções</th>
                    <th className="text-left font-medium px-3 py-2">Pode em</th>
                    <th className="text-left font-medium px-3 py-2">
                      Observação
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {painel.destinatarios.map((d) => {
                    const mine = painel.respostas.filter(
                      (r) => r.membro_id === d.membro_id && r.disponivel,
                    );
                    return (
                      <tr
                        key={d.membro_id}
                        className="border-t border-border align-top"
                      >
                        <td className="px-4 py-2 font-medium whitespace-nowrap">
                          {d.nome}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {d.ministerio_ids.map(nomeFuncao).join(", ")}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {!d.respondido_em ? (
                            <span className="text-muted-foreground">
                              Não respondeu
                            </span>
                          ) : mine.length === 0 ? (
                            <span className="text-rose-700">Nenhuma data</span>
                          ) : (
                            painel.datas.map((dt) => {
                              const fs = mine
                                .filter((r) => r.data === dt)
                                .map((r) => nomeFuncao(r.ministerio_id));
                              return fs.length ? (
                                <div key={dt}>
                                  {dataComDia(dt)}: {fs.join(", ")}
                                </div>
                              ) : null;
                            })
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          {d.observacao ?? ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <AlertDialog
        open={!!confirmar}
        onOpenChange={(v) => !v && setConfirmar(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmar === "encerrar"
                ? "Encerrar consulta?"
                : confirmar === "excluir"
                  ? "Excluir rascunho?"
                  : confirmar === "vincular"
                    ? "Sincronizar com as Missas Padrão?"
                    : "Publicar consulta?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmar === "encerrar" &&
                "Ninguém mais conseguirá responder, nem editar a resposta. As respostas já dadas continuam no painel."}
              {confirmar === "excluir" &&
                "O rascunho será apagado. Isso não pode ser desfeito."}
              {confirmar === "publicar" &&
                (c.recorrente
                  ? 'A lista de destinatários será congelada agora e todos receberão uma notificação no portal. Cada dia da semana também será cadastrado em Missas Padrão (ou vinculado à missa que já existir no mesmo dia e horário), e as respostas dos membros passarão a valer em "Missas que não consegue servir".'
                  : "A lista de destinatários será congelada agora e todos receberão uma notificação no portal.")}
              {confirmar === "vincular" &&
                'Cadastra em Missas Padrão os dias que ainda não estão vinculados e aplica as respostas já recebidas em "Missas que não consegue servir" de cada membro. Pode repetir sem duplicar.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirmar) acao.mutate(confirmar);
              }}
              disabled={acao.isPending}
            >
              {acao.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              )}
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
