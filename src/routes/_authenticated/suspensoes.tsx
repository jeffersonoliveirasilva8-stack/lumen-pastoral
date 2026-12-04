import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import {
  ArrowLeft,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  RefreshCw,
  Loader2,
  Undo2,
  Eye,
} from "lucide-react";
import { SubscriptionGate } from "@/components/billing/SubscriptionGate";
import { useSetPageTabs } from "@/contexts/page-tabs";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ListSkeleton } from "@/components/ui/page-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  agrupar,
  justificativaValida,
  mensagemErroSuspensao,
  resumoCriterio,
  JUSTIFICATIVA_MIN,
  type AbaSuspensao,
  type SuspensaoLinha,
  type EventoSuspensao,
  rotuloEvento,
} from "@/biblioteca/suspensoes";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute("/_authenticated/suspensoes")({
  component: () => (
    <SubscriptionGate feature="ranking">
      <SuspensoesPage />
    </SubscriptionGate>
  ),
  head: () => ({ meta: [{ title: "Suspensões — Painel Pastoral" }] }),
});

type Acao = {
  tipo: "aprovar" | "rejeitar" | "retirar" | "manter";
  linha: SuspensaoLinha;
};

const ABAS: { id: AbaSuspensao; label: string; vazio: string }[] = [
  {
    id: "pendentes",
    label: "Pendentes",
    vazio: "Nenhum pedido aguardando decisão.",
  },
  { id: "aprovadas", label: "Aprovadas", vazio: "Nenhuma suspensão aprovada." },
  { id: "rejeitadas", label: "Rejeitadas", vazio: "Nenhum pedido rejeitado." },
  {
    id: "reavaliacao",
    label: "Reavaliação",
    vazio: "Nenhuma suspensão precisa de reavaliação.",
  },
];

const fmt = (d: string | null | undefined) =>
  d ? format(new Date(d), "d 'de' MMM yyyy, HH:mm", { locale: ptBR }) : "—";

const ORIGEM: Record<string, string> = {
  automatica: "Automática (regra de ausências)",
  legado_automatica:
    "Legado — criada antes do fluxo de aprovação, sem aprovação registrada",
  manual: "Manual / outro motivo",
};

function SuspensoesPage() {
  const { profile } = useAuth();
  const qc = useQueryClient();
  const paroquiaId = profile?.paroquia_id ?? null;
  const [aba, setAba] = useState<AbaSuspensao>("pendentes");
  const [acao, setAcao] = useState<Acao | null>(null);
  const [justificativa, setJustificativa] = useState("");
  useSetPageTabs([]);

  const {
    data: linhas = [],
    isLoading,
    error,
  } = useQuery<SuspensaoLinha[]>({
    queryKey: ["suspensoes", paroquiaId],
    enabled: !!paroquiaId,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("coord_listar_suspensoes", {
        p_paroquia_id: paroquiaId,
      });
      if (error) throw error;
      return (data ?? []) as SuspensaoLinha[];
    },
  });

  const grupos = useMemo(() => agrupar(linhas), [linhas]);

  const reavaliar = useMutation({
    mutationFn: async () => {
      const { data, error } = await anyDb.rpc(
        "coord_calcular_suspensoes_fase6c",
        { p_paroquia_id: paroquiaId },
      );
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      return data as {
        novos_pedidos?: number;
        sinalizadas_reavaliacao?: number;
      };
    },
    onSuccess: (d) => {
      toast.success(
        `Avaliação concluída: ${d.novos_pedidos ?? 0} novo(s) pedido(s), ${d.sinalizadas_reavaliacao ?? 0} sinalizada(s). Nada foi suspenso automaticamente.`,
      );
      qc.invalidateQueries({ queryKey: ["suspensoes", paroquiaId] });
    },
    onError: (e: unknown) =>
      toast.error(
        mensagemErroSuspensao(e instanceof Error ? e.message : String(e)),
      ),
  });

  const executar = useMutation({
    mutationFn: async (a: Acao) => {
      const j = justificativa.trim() || null;
      let res;
      if (a.tipo === "aprovar" || a.tipo === "rejeitar") {
        res = await anyDb.rpc("coord_decidir_suspensao", {
          p_decisao_id: a.linha.id,
          p_aprovar: a.tipo === "aprovar",
          p_justificativa: j,
        });
      } else if (a.tipo === "retirar") {
        res = await anyDb.rpc("coord_restabelecer_membro_presenca", {
          p_membro_id: a.linha.membro_id,
          p_motivo: j,
        });
      } else {
        res = await anyDb.rpc("coord_revisar_suspensao", {
          p_decisao_id: a.linha.id,
          p_justificativa: j,
        });
      }
      if (res.error) throw res.error;
      if (res.data?.error) throw new Error(res.data.error);
      return res.data;
    },
    onSuccess: (_d, a) => {
      toast.success(
        a.tipo === "aprovar"
          ? "Suspensão aprovada e aplicada."
          : a.tipo === "rejeitar"
            ? "Pedido rejeitado. Ninguém foi suspenso."
            : a.tipo === "retirar"
              ? "Suspensão retirada. Imunidade de 45 dias registrada."
              : "Revisão registrada. A suspensão foi mantida.",
      );
      setAcao(null);
      setJustificativa("");
      qc.invalidateQueries({ queryKey: ["suspensoes", paroquiaId] });
      qc.invalidateQueries({
        queryKey: ["elegibilidade-presenca", paroquiaId],
      });
    },
    onError: (e: unknown) => {
      toast.error(
        mensagemErroSuspensao(
          e instanceof Error
            ? e.message
            : String((e as { message?: string })?.message ?? e),
        ),
      );
      qc.invalidateQueries({ queryKey: ["suspensoes", paroquiaId] });
    },
  });

  // Justificativa: obrigatória para rejeitar, retirar e manter; opcional ao aprovar
  const obrigatoria = acao ? acao.tipo !== "aprovar" : false;
  const podeConfirmar =
    !acao || !obrigatoria || justificativaValida(justificativa);

  const TITULO: Record<Acao["tipo"], string> = {
    aprovar: "Aprovar suspensão",
    rejeitar: "Rejeitar pedido",
    retirar: "Retirar suspensão",
    manter: "Manter suspensão após revisão",
  };
  const DESC: Record<Acao["tipo"], string> = {
    aprovar:
      "O membro passa a ficar suspenso (só será escalado em último recurso). A decisão e quem a tomou ficam registrados.",
    rejeitar:
      "O membro NÃO será suspenso por estas ausências. A justificativa fica registrada.",
    retirar:
      "A suspensão é encerrada e o membro recebe 45 dias de imunidade contra nova suspensão. O histórico é preservado.",
    manter:
      "Registra que você revisou este caso e decidiu manter a suspensão. Nada é removido.",
  };

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="page-header">
        <div>
          <Link
            to="/ranking"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground mb-1"
          >
            <ArrowLeft className="h-3 w-3" /> Avaliação de Participação
          </Link>
          <h1 className="page-header-title">Suspensões por ausência</h1>
          <p className="page-header-sub">
            Nenhuma suspensão é aplicada sem a aprovação da coordenação ou da
            administração paroquial.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => reavaliar.mutate()}
          disabled={reavaliar.isPending || !paroquiaId}
        >
          {reavaliar.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          <span className="ml-1.5">Reavaliar agora</span>
        </Button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 rounded-xl bg-muted/50 border border-border">
        {ABAS.map((t) => (
          <button
            key={t.id}
            onClick={() => setAba(t.id)}
            className={`rounded-lg px-2 py-2 text-xs font-medium transition ${aba === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground"}`}
          >
            {t.label}{" "}
            <span className="opacity-70">({grupos[t.id].length})</span>
          </button>
        ))}
      </div>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <EmptyState
          icon={ShieldAlert}
          title="Não foi possível carregar"
          description="Tente novamente em instantes."
        />
      ) : grupos[aba].length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={ABAS.find((t) => t.id === aba)!.vazio}
          description=""
        />
      ) : (
        <div className="space-y-3">
          {grupos[aba].map((l) => (
            <CartaoSuspensao
              key={l.id}
              l={l}
              aba={aba}
              onAcao={(tipo) => {
                setJustificativa("");
                setAcao({ tipo, linha: l });
              }}
            />
          ))}
        </div>
      )}

      <Dialog
        open={!!acao}
        onOpenChange={(o) => {
          if (!o && !executar.isPending) {
            setAcao(null);
            setJustificativa("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          {acao && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {TITULO[acao.tipo]} — {acao.linha.membro_nome}
                </DialogTitle>
                <DialogDescription>{DESC[acao.tipo]}</DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  Justificativa{" "}
                  {obrigatoria
                    ? `(obrigatória, mínimo ${JUSTIFICATIVA_MIN} caracteres)`
                    : "(opcional)"}
                </label>
                <Textarea
                  value={justificativa}
                  onChange={(e) => setJustificativa(e.target.value)}
                  rows={3}
                  maxLength={500}
                  placeholder="Explique o motivo da decisão"
                />
              </div>
              <DialogFooter className="gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setAcao(null);
                    setJustificativa("");
                  }}
                  disabled={executar.isPending}
                >
                  Cancelar
                </Button>
                <Button
                  onClick={() => executar.mutate(acao)}
                  disabled={!podeConfirmar || executar.isPending}
                >
                  {executar.isPending ? "Enviando…" : "Confirmar"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CartaoSuspensao({
  l,
  aba,
  onAcao,
}: {
  l: SuspensaoLinha;
  aba: AbaSuspensao;
  onAcao: (t: Acao["tipo"]) => void;
}) {
  const crit = resumoCriterio(l.criterio) ?? l.motivo;
  const atual =
    l.criterio_atendido === false ? resumoCriterio(l.criterio_atual) : null;
  const vigente = l.status === "aprovada" && l.ativa;
  const statusTxt =
    l.status === "pendente"
      ? "Pendente de aprovação"
      : l.status === "rejeitada"
        ? "Rejeitada"
        : l.ativa
          ? "Suspensão em vigor"
          : "Suspensão retirada";
  const cor =
    l.status === "pendente"
      ? "bg-amber-100 text-amber-800"
      : l.status === "rejeitada"
        ? "bg-muted text-muted-foreground"
        : l.ativa
          ? "bg-orange-100 text-orange-800"
          : "bg-emerald-100 text-emerald-800";

  return (
    <div className="rounded-xl border border-border bg-card p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium leading-tight break-words">
            {l.membro_nome}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5 break-words">
            {l.funcoes?.length ? l.funcoes.join(" · ") : "Sem função vinculada"}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${cor}`}
        >
          {statusTxt}
        </span>
      </div>

      <dl className="text-xs space-y-1.5">
        <Linha t="Critério" v={crit ?? "—"} />
        <Linha t="Identificado em" v={fmt(l.identificada_em)} />
        <Linha t="Origem" v={ORIGEM[l.origem] ?? l.origem} />
        {l.status === "pendente" && l.criterio_atendido === false && (
          <p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 px-2 py-1.5">
            Atenção: este membro não atinge mais o critério
            {atual ? ` (${atual})` : ""}. Avalie antes de decidir.
          </p>
        )}
        {vigente && l.criterio_atendido === false && (
          <p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 px-2 py-1.5">
            Não atinge mais o critério{atual ? ` (${atual})` : ""}, mas a
            suspensão foi mantida até uma decisão sua. Reavaliado em{" "}
            {fmt(l.reavaliado_em)}.
          </p>
        )}
        {l.origem === "legado_automatica" && !l.decidido_em && vigente && (
          <p className="rounded-lg bg-muted px-2 py-1.5 text-muted-foreground">
            Legado: suspensão aplicada antes do fluxo de aprovação. Não há
            aprovação registrada.
          </p>
        )}
        {l.decidido_em && (
          <Linha
            t={l.status === "rejeitada" ? "Rejeitada por" : "Aprovada por"}
            v={`${l.decidido_por_nome ?? "—"} em ${fmt(l.decidido_em)}`}
          />
        )}
        {l.decisao_justificativa && (
          <Linha t="Justificativa" v={l.decisao_justificativa} />
        )}
        {l.encerrada_em && (
          <Linha
            t="Retirada por"
            v={`${l.encerrada_por_nome ?? "—"} em ${fmt(l.encerrada_em)}`}
          />
        )}
        {l.encerrada_motivo && (
          <Linha t="Motivo da retirada" v={l.encerrada_motivo} />
        )}
        {l.imune_ate && (
          <Linha
            t="Imunidade até"
            v={format(new Date(l.imune_ate + "T12:00:00"), "d 'de' MMM yyyy", {
              locale: ptBR,
            })}
          />
        )}
        {l.revisada_em && (
          <Linha
            t="Última revisão"
            v={`${l.revisada_por_nome ?? "—"} em ${fmt(l.revisada_em)}${l.revisao_justificativa ? ` — ${l.revisao_justificativa}` : ""}`}
          />
        )}
      </dl>

      <Historico membroId={l.membro_id} />

      {l.status === "pendente" && (
        <div className="flex gap-2">
          <Button
            size="sm"
            className="flex-1"
            onClick={() => onAcao("aprovar")}
          >
            <CheckCircle2 className="h-4 w-4 mr-1" />
            Aprovar
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="flex-1"
            onClick={() => onAcao("rejeitar")}
          >
            <XCircle className="h-4 w-4 mr-1" />
            Rejeitar
          </Button>
        </div>
      )}
      {vigente && (
        <div className="flex gap-2">
          {aba === "reavaliacao" && (
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={() => onAcao("manter")}
            >
              <Eye className="h-4 w-4 mr-1" />
              Manter
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="flex-1"
            onClick={() => onAcao("retirar")}
          >
            <Undo2 className="h-4 w-4 mr-1" />
            Retirar suspensão
          </Button>
        </div>
      )}
    </div>
  );
}

function Historico({ membroId }: { membroId: string }) {
  const [aberto, setAberto] = useState(false);
  const { data: eventos = [], isLoading } = useQuery<EventoSuspensao[]>({
    queryKey: ["suspensao-eventos", membroId],
    enabled: aberto,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc(
        "coord_listar_eventos_suspensao",
        { p_membro_id: membroId },
      );
      if (error) throw error;
      return (data ?? []) as EventoSuspensao[];
    },
  });
  return (
    <div className="border-t border-border pt-2">
      <button
        className="text-xs text-muted-foreground underline"
        onClick={() => setAberto((v) => !v)}
      >
        {aberto ? "Ocultar histórico" : "Ver histórico"}
      </button>
      {aberto && (
        <ol className="mt-2 space-y-2 border-l border-border pl-3">
          {isLoading && (
            <li className="text-xs text-muted-foreground">Carregando…</li>
          )}
          {eventos.map((e) => (
            <li key={e.id} className="text-xs">
              <p className="font-medium">{rotuloEvento(e)}</p>
              <p className="text-muted-foreground">
                {fmt(e.criado_em)} ·{" "}
                {e.ator_nome ?? (e.ator_papel === "sistema" ? "Sistema" : "—")}
                {e.ator_papel !== "sistema"
                  ? ` (${e.ator_papel.replace("_", " ")})`
                  : ""}
              </p>
              {e.justificativa && (
                <p className="break-words">{e.justificativa}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Linha({ t, v }: { t: string; v: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-28 shrink-0 text-muted-foreground">{t}</dt>
      <dd className="min-w-0 break-words">{v}</dd>
    </div>
  );
}
