import { createFileRoute } from "@tanstack/react-router";
import { useSetPageTabs } from "@/contexts/page-tabs";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  Loader2, ArrowLeftRight, CheckCircle2, XCircle,
  AlertTriangle, HandHelping, ChevronDown, ChevronUp,
  Users, Search, BarChart3, RefreshCw,
} from "lucide-react";
import { RelatoriosContent } from "@/routes/_authenticated/relatorios-substituicoes";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute("/_authenticated/substituicoes")({
  component: AdminSubstituicoes,
  head: () => ({ meta: [{ title: "Substituições — Lumen Pastoral" }] }),
});

type Substituicao = {
  id: string;
  status: string;
  motivo_solicitacao: string | null;
  motivo_rejeicao: string | null;
  aprovado_em: string | null;
  created_at: string;
  recusado_em: string | null;
  escala_id: string;
  escala_titulo: string;
  escala_data: string;
  ministerio_id: string;
  ministerio_nome: string;
  ministerio_cor: string;
  solicitante_nome: string;
  substituto_nome: string | null;
  substituto_sugerido_nome: string | null;
  aprovador_nome: string | null;
  aberta_para_membros: boolean;
  solene: boolean;
  /** Troca indicada pelo próprio membro (menos de 48h, no lugar da recusa) */
  indicado_pelo_solicitante?: boolean;
};

type Substituto = {
  membro_id: string;
  nome: string;
  score: number;
  dias_sem_servir: number | null;
  taxa_presenca: number | null;
};

const STATUS_FILTER = [
  { value: null, label: "Todas" },
  { value: "com_voluntario", label: "Com voluntário" },
  { value: "solicitada", label: "Aguardando" },
  { value: "aprovada", label: "Aprovadas" },
  { value: "rejeitada", label: "Rejeitadas" },
  { value: "cancelada", label: "Canceladas" },
];


function AdminSubstituicoes() {
  const { profile, isAdmin, isCoordenador } = useAuth();
  const paroquiaId = profile?.paroquia_id ?? null;
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<"gestao" | "relatorios">("gestao");
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectMotivo, setRejectMotivo] = useState("");
  const [substitutosModal, setSubstitutosModal] = useState<{ substId: string; escalaId: string; ministerioId: string } | null>(null);
  const [sortMode, setSortMode] = useState<"dias" | "presenca" | "score">("dias");
  const [searchTerm, setSearchTerm] = useState("");

  const { data: configEscalas } = useQuery<{ substituicao_ativa: boolean } | null>({
    queryKey: ["config-escalas", paroquiaId],
    enabled: !!paroquiaId,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data } = await anyDb
        .from("paroquia_config_escalas")
        .select("substituicao_ativa")
        .eq("paroquia_id", paroquiaId)
        .maybeSingle();
      return data;
    },
  });

  const substituicaoAtiva = configEscalas?.substituicao_ativa ?? false;
  const isCoord = isAdmin || isCoordenador;

  const { data: substituicoes = [], isLoading, refetch } = useQuery<Substituicao[]>({
    queryKey: ["admin-substituicoes", paroquiaId, statusFilter],
    enabled: !!paroquiaId,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("coord_get_substituicoes", {
        p_status: statusFilter ?? null,
      });
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: substitutos = [], isLoading: loadingSubstitutos } = useQuery<Substituto[]>({
    queryKey: ["admin-substitutos", substitutosModal?.escalaId, substitutosModal?.ministerioId],
    enabled: !!substitutosModal,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("admin_buscar_substitutos", {
        p_escala_id:     substitutosModal!.escalaId,
        p_ministerio_id: substitutosModal!.ministerioId,
      });
      if (error) throw error;
      return data ?? [];
    },
  });

  const aprovarMutation = useMutation({
    mutationFn: async (substId: string) => {
      const { data, error } = await anyDb.rpc("coord_aprovar_substituicao", {
        p_substituicao_id: substId,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao aprovar");
      return data;
    },
    onSuccess: (_data, substId) => {
      qc.invalidateQueries({ queryKey: ["admin-substituicoes"] });
      toast.success("Substituição aprovada. Escala atualizada.");
      anyDb.functions
        .invoke("notificar-substituicao", { body: { substituicao_id: substId, acao: "aprovada" } })
        .catch((err: unknown) => {
          console.error("[notificar-substituicao] aprovada:", err);
          toast.warning("Substituição aprovada, mas o envio da notificação falhou.");
        });
    },
    onError: (e: Error) => {
      const msg = e.message === "substituicao_sem_voluntario"
        ? "Esta substituição não tem voluntário ainda."
        : e.message === "sem_permissao"
        ? "Você não tem permissão para aprovar substituições."
        : e.message;
      toast.error(msg);
    },
  });

  const reenviarMutation = useMutation({
    mutationFn: async (substId: string) => {
      const { data, error } = await anyDb.rpc("coord_reenviar_notificacao_substituicao", {
        p_substituicao_id: substId,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao reenviar");
      return data;
    },
    onSuccess: () => toast.success("Notificações reenviadas aos membros elegíveis."),
    onError: (e: Error) => {
      const msg = e.message === "sem_permissao" ? "Sem permissão."
        : e.message === "status_invalido"       ? "Só é possível reenviar para substituições abertas."
        : e.message === "nao_encontrada"        ? "Substituição não encontrada."
        : "Erro ao reenviar notificações.";
      toast.error(msg);
    },
  });

  const rejeitarMutation = useMutation({
    mutationFn: async ({ substId, motivo }: { substId: string; motivo: string }) => {
      const { data, error } = await anyDb.rpc("coord_rejeitar_substituicao", {
        p_substituicao_id: substId,
        p_motivo:          motivo.trim() || null,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao rejeitar");
      return data;
    },
    onSuccess: (data, { substId }) => {
      qc.invalidateQueries({ queryKey: ["admin-substituicoes"] });
      // acao retornada pelo banco: 'voluntario_rejeitado' (volta p/ solicitada)
      // ou 'rejeitada' (encerra a solicitação)
      const acao = data?.acao ?? "rejeitada";
      const substituto_id = data?.substituto_id ?? null;
      const msg = acao === "voluntario_rejeitado"
        ? "Candidatura rejeitada. Substituição reaberta para novos voluntários."
        : "Substituição rejeitada. Solicitante notificado.";
      toast.success(msg);
      anyDb.functions
        .invoke("notificar-substituicao", {
          body: { substituicao_id: substId, acao, substituto_id },
        })
        .catch((err: unknown) => {
          console.error("[notificar-substituicao] rejeição:", err);
          toast.warning("Substituição rejeitada, mas o envio da notificação falhou.");
        });
      setRejectId(null);
      setRejectMotivo("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const liberarVagaMutation = useMutation({
    mutationFn: async (substId: string) => {
      const { data, error } = await anyDb.rpc("coord_liberar_vaga_substituicao", {
        p_substituicao_id: substId,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao liberar vaga");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-substituicoes"] });
      toast.success("Vaga liberada para os membros do ministério.");
    },
    onError: (e: Error) => {
      const msg = e.message === "sem_permissao"    ? "Sem permissão para liberar vagas."
                : e.message === "nao_encontrada"   ? "Substituição não encontrada."
                : e.message === "status_invalido"  ? "Esta substituição não pode ser modificada."
                : "Erro ao liberar vaga.";
      toast.error(msg);
    },
  });

  const indicarMutation = useMutation({
    mutationFn: async ({ substId, membroId }: { substId: string; membroId: string }) => {
      const { data, error } = await anyDb.rpc("coord_indicar_substituto", {
        p_substituicao_id: substId,
        p_membro_id: membroId,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao indicar substituto");
      return data as { old_substituto_id: string | null; solicitante_id: string };
    },
    onSuccess: (data, { substId }) => {
      qc.invalidateQueries({ queryKey: ["admin-substituicoes"] });
      setSubstitutosModal(null);
      toast.success("Substituto indicado e escala atualizada.");
      // Notifica solicitante + novo substituto
      anyDb.functions.invoke("notificar-substituicao", {
        body: { substituicao_id: substId, acao: "aprovada" },
      }).catch(() => {});
      // Notifica voluntário deslocado (se havia outro)
      if (data.old_substituto_id) {
        anyDb.functions.invoke("notificar-substituicao", {
          body: { substituicao_id: substId, acao: "voluntario_rejeitado", substituto_id: data.old_substituto_id },
        }).catch(() => {});
      }
    },
    onError: (e: Error) => {
      const msg = e.message === "sem_permissao"  ? "Sem permissão."
                : e.message === "status_invalido" ? "Esta substituição não pode ser modificada."
                : e.message === "membro_invalido" ? "Membro não encontrado ou inativo."
                : "Erro ao indicar substituto.";
      toast.error(msg);
    },
  });

  const filtered = substituicoes.filter((s) => {
    if (!searchTerm) return true;
    const q = searchTerm.toLowerCase();
    return (
      s.solicitante_nome?.toLowerCase().includes(q) ||
      s.substituto_nome?.toLowerCase().includes(q) ||
      s.escala_titulo?.toLowerCase().includes(q) ||
      s.ministerio_nome?.toLowerCase().includes(q)
    );
  });

  const pendentes = substituicoes.filter((s) => ["com_voluntario", "solicitada"].includes(s.status)).length;
  const aprovadas = substituicoes.filter((s) => s.status === "aprovada").length;
  const rejeitadas = substituicoes.filter((s) => s.status === "rejeitada").length;
  const canceladas = substituicoes.filter((s) => s.status === "cancelada").length;

  useSetPageTabs([]);

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 lg:px-6 space-y-6 pb-10">

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="page-header-title">Substituições</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Gerencie solicitações de troca de escala da paróquia.
          </p>
        </div>
        {pendentes > 0 && activeTab === "gestao" && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3 py-2 text-sm text-amber-700 dark:text-amber-400 shrink-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="font-semibold">{pendentes} pendente{pendentes !== 1 ? "s" : ""}</span>
          </div>
        )}
      </div>

      {/* Banner: feature desabilitada — aviso informacional para coord, bloqueante para membros */}
      {!substituicaoAtiva && !isCoord && (
        <div className="rounded-2xl border border-border bg-muted/30 p-6 text-center space-y-3">
          <ArrowLeftRight className="h-8 w-8 mx-auto text-muted-foreground/40" />
          <div>
            <p className="text-sm font-semibold text-foreground">Substituições desabilitadas</p>
            <p className="text-xs text-muted-foreground mt-1">
              As substituições estão desabilitadas para esta paróquia no momento.
            </p>
          </div>
        </div>
      )}

      {/* Aviso informacional para coordenador quando feature está desabilitada */}
      {!substituicaoAtiva && isCoord && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Substituições desabilitadas para membros.{" "}
            <a href="/configuracoes-escalas" className="font-semibold underline underline-offset-2">
              Ativar em Configurações → Escalas
            </a>
          </span>
        </div>
      )}

      {/* Indicadores de status — com dados */}
      {substituicoes.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-3 py-2.5 text-center">
            <p className="text-xl font-serif font-bold text-amber-600">{pendentes}</p>
            <p className="text-[10px] uppercase tracking-wide text-amber-700/70 mt-0.5">Pendentes</p>
          </div>
          <div className="rounded-xl border border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800 px-3 py-2.5 text-center">
            <p className="text-xl font-serif font-bold text-green-600">{aprovadas}</p>
            <p className="text-[10px] uppercase tracking-wide text-green-700/70 mt-0.5">Aprovadas</p>
          </div>
          <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-800 px-3 py-2.5 text-center">
            <p className="text-xl font-serif font-bold text-red-600">{rejeitadas}</p>
            <p className="text-[10px] uppercase tracking-wide text-red-700/70 mt-0.5">Rejeitadas</p>
          </div>
          <div className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-center">
            <p className="text-xl font-serif font-bold text-muted-foreground">{canceladas}</p>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground/60 mt-0.5">Canceladas</p>
          </div>
        </div>
      )}

      {/* Abas: Gestão | Relatórios */}
      <div className="flex gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => setActiveTab("gestao")}
          className={`px-4 py-2 text-sm font-medium transition border-b-2 -mb-px ${
            activeTab === "gestao"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <ArrowLeftRight className="h-3.5 w-3.5 inline mr-1.5" />
          Gestão
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("relatorios")}
          className={`px-4 py-2 text-sm font-medium transition border-b-2 -mb-px ${
            activeTab === "relatorios"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5 inline mr-1.5" />
          Relatórios
        </button>
      </div>

      <>
      {/* Aba Relatórios */}
      {activeTab === "relatorios" && <RelatoriosContent />}

      {/* Aba Gestão — Filtros */}
      {activeTab === "gestao" && <>

      {/* Filtros */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {STATUS_FILTER.map((f) => (
            <button
              key={String(f.value)}
              type="button"
              onClick={() => setStatusFilter(f.value)}
              className={`text-xs px-3 py-1.5 rounded-full border transition ${
                statusFilter === f.value
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            placeholder="Buscar por membro ou escala…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-input bg-background text-sm outline-none focus:border-ring"
          />
        </div>
      </div>

      {/* Lista */}
      {isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-border p-10 text-center">
          <ArrowLeftRight className="h-8 w-8 mx-auto text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">
            {searchTerm ? "Nenhum resultado encontrado." : "Nenhuma substituição encontrada."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((s) => (
            <SubstAdminCard
              key={s.id}
              subst={s}
              onAprovar={() => aprovarMutation.mutate(s.id)}
              onRejeitar={() => setRejectId(s.id)}
              onReenviar={() => reenviarMutation.mutate(s.id)}
              onLiberarVaga={() => liberarVagaMutation.mutate(s.id)}
              onBuscarSubstitutos={(escalaId, ministerioId) =>
                setSubstitutosModal({ substId: s.id, escalaId, ministerioId })
              }
              saving={aprovarMutation.isPending || rejeitarMutation.isPending}
              reenviando={reenviarMutation.isPending}
              liberando={liberarVagaMutation.isPending}
            />
          ))}
        </div>
      )}

      {/* Dialog: rejeitar */}
      <Dialog open={!!rejectId} onOpenChange={(o) => { if (!o) { setRejectId(null); setRejectMotivo(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rejeitar substituição</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <p className="text-sm text-muted-foreground">
              Informe o motivo. <span className="text-destructive font-medium">Obrigatório</span> — o solicitante será notificado.
            </p>
            <textarea
              value={rejectMotivo}
              onChange={(e) => setRejectMotivo(e.target.value)}
              placeholder="Ex: o voluntário não tem a qualificação necessária para este ministério…"
              rows={3}
              className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring resize-none"
            />
            {rejectMotivo.trim().length > 0 && rejectMotivo.trim().length < 15 && (
              <p className="text-[11px] text-destructive">Digite ao menos 15 caracteres para que o motivo seja claro.</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRejectId(null); setRejectMotivo(""); }}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              disabled={rejeitarMutation.isPending || rejectMotivo.trim().length < 15}
              onClick={() => rejectId && rejeitarMutation.mutate({ substId: rejectId, motivo: rejectMotivo })}
            >
              {rejeitarMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
              Confirmar rejeição
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: buscar substitutos */}
      <Dialog open={!!substitutosModal} onOpenChange={(o) => { if (!o) { setSubstitutosModal(null); setSortMode("dias"); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-4 w-4" />
              Membros qualificados para substituir
            </DialogTitle>
          </DialogHeader>
          {/* Sort toggle */}
          {substitutos.length > 1 && (
            <div className="flex gap-1 rounded-xl border border-border p-1">
              {([ ["dias", "Tempo sem servir"], ["presenca", "Comparecimento"], ["score", "Pontuação"] ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  onClick={() => setSortMode(mode)}
                  className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
                    sortMode === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {loadingSubstitutos ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : substitutos.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              Nenhum membro qualificado e disponível para essa função.
            </p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {substitutos.length} membro{substitutos.length !== 1 ? "s" : ""} elegível{substitutos.length !== 1 ? "s" : ""}
              </p>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {[...substitutos].sort((a, b) => {
                  if (sortMode === "presenca") return (b.taxa_presenca ?? 0) - (a.taxa_presenca ?? 0);
                  if (sortMode === "score")    return b.score - a.score;
                  // dias: null (nunca convocado) = mais tempo sem servir = primeira posição
                  if (a.dias_sem_servir === null && b.dias_sem_servir === null) return 0;
                  if (a.dias_sem_servir === null) return -1;
                  if (b.dias_sem_servir === null) return 1;
                  return b.dias_sem_servir - a.dias_sem_servir;
                }).map((s, idx) => (
                  <div
                    key={s.membro_id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-xs font-mono text-muted-foreground/60 w-4 shrink-0 text-right">{idx + 1}</span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{s.nome}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {s.dias_sem_servir !== null ? `${s.dias_sem_servir}d sem servir` : "nunca convocado"}
                          {" · "}
                          {s.taxa_presenca !== null ? `${s.taxa_presenca}% presença` : "sem histórico"}
                          {" · "}{s.score}pts
                        </p>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0 h-7 text-xs rounded-lg"
                      disabled={indicarMutation.isPending}
                      onClick={() => substitutosModal && indicarMutation.mutate({ substId: substitutosModal.substId, membroId: s.membro_id })}
                    >
                      {indicarMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Escalar"}
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSubstitutosModal(null); setSortMode("dias"); }}>Fechar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      </>}
      </>
    </div>
  );
}

// ── SubstAdminCard ────────────────────────────────────────────

function SubstAdminCard({
  subst, onAprovar, onRejeitar, onReenviar, onLiberarVaga, onBuscarSubstitutos, saving, reenviando, liberando,
}: {
  subst: Substituicao;
  onAprovar: () => void;
  onRejeitar: () => void;
  onReenviar: () => void;
  onLiberarVaga: () => void;
  onBuscarSubstitutos: (escalaId: string, ministerioId: string) => void;
  saving: boolean;
  reenviando: boolean;
  liberando: boolean;
}) {
  const [expanded, setExpanded] = useState(subst.status === "com_voluntario");
  const dateObj = new Date(subst.escala_data + "T12:00:00");
  const isUrgent = subst.status === "com_voluntario";
  const canAct = ["solicitada", "com_voluntario"].includes(subst.status);

  return (
    <div
      className={`rounded-2xl border bg-card overflow-hidden ${
        isUrgent ? "border-blue-200 dark:border-blue-800 shadow-sm" : "border-border"
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full text-left"
      >
        <div className="p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <StatusBadge status={subst.status} type="substituicao" showDot />
                {isUrgent && (
                  <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 animate-pulse">
                    ⚡ Aguarda aprovação
                  </span>
                )}
              </div>
              <p className="text-sm font-semibold leading-snug">{subst.escala_titulo}</p>
              <p className="text-xs text-muted-foreground capitalize mt-0.5">
                {format(dateObj, "EEEE, d 'de' MMMM", { locale: ptBR })}
                {" · "}
                <span style={{ color: subst.ministerio_cor }}>{subst.ministerio_nome}</span>
              </p>
            </div>
            {expanded
              ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0 mt-1" />
              : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0 mt-1" />}
          </div>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-border/40 px-4 py-3 space-y-3">
          {/* Pessoas envolvidas */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <p className="text-muted-foreground/70 mb-0.5">Solicitante</p>
              <p className="font-semibold">{subst.solicitante_nome}</p>
            </div>
            {subst.substituto_nome && (
              <div>
                <p className="text-muted-foreground/70 mb-0.5">
                  {subst.status === "aprovada" ? "Substituto confirmado" : "Voluntário"}
                </p>
                <p className="font-semibold text-blue-700 dark:text-blue-400">
                  <HandHelping className="h-3 w-3 inline mr-1" />
                  {subst.substituto_nome}
                </p>
              </div>
            )}
          </div>

          {subst.motivo_solicitacao && (
            <p className="text-xs text-muted-foreground italic border-l-2 border-border pl-2">
              "{subst.motivo_solicitacao}"
            </p>
          )}

          <div className="text-[11px] text-muted-foreground/70 space-y-0.5">
            {subst.recusado_em && (
              <p>Recusado em {format(new Date(subst.recusado_em), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}</p>
            )}
            <p>Solicitado em {format(new Date(subst.created_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}</p>
          </div>

          {subst.status === "aprovada" && subst.aprovador_nome && (
            <p className="text-xs text-green-700 dark:text-green-400">
              <CheckCircle2 className="h-3 w-3 inline mr-1" />
              Aprovado por {subst.aprovador_nome}
              {subst.aprovado_em && " · " + format(new Date(subst.aprovado_em), "d/MM/yyyy HH:mm")}
            </p>
          )}

          {subst.status === "rejeitada" && subst.motivo_rejeicao && (
            <p className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-lg px-3 py-2">
              Motivo da rejeição: {subst.motivo_rejeicao}
            </p>
          )}

          {/* Voluntário aguardando aprovação */}
          {subst.status === "com_voluntario" && subst.substituto_nome && (
            <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-950/20 dark:border-blue-800 px-3 py-2">
              <HandHelping className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                  {subst.indicado_pelo_solicitante
                    ? `${subst.solicitante_nome} indicou ${subst.substituto_nome} para ir no lugar`
                    : `${subst.substituto_nome} quer substituir`}
                </p>
                <p className="text-[11px] text-blue-600/70 dark:text-blue-400/70">
                  {subst.indicado_pelo_solicitante
                    ? "Menos de 48h · aprove a troca ou rejeite (o membro continua escalado)"
                    : "Aguarda aprovação · você também pode indicar outro membro"}
                </p>
              </div>
            </div>
          )}

          {/* Sugestão do membro solicitante */}
          {subst.substituto_sugerido_nome && subst.status === "solicitada" && (
            <div className="flex items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 dark:bg-violet-950/20 dark:border-violet-800 px-3 py-2">
              <HandHelping className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-violet-700 dark:text-violet-300">
                  Sugestão do membro: {subst.substituto_sugerido_nome}
                </p>
                <p className="text-[11px] text-violet-600/70 dark:text-violet-400/70">
                  Use "Buscar substituto" para escalar diretamente ou aprovar outro
                </p>
              </div>
            </div>
          )}

          {/* Banner: solenidade aguardando coord */}
          {subst.solene && subst.status === "solicitada" && !subst.aberta_para_membros && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-3 py-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Solenidade — vaga aguardando coordenação</p>
                <p className="text-[11px] text-amber-600/70 dark:text-amber-400/70 mt-0.5">
                  Os membros ainda não foram notificados. Libere a vaga manualmente quando estiver pronto.
                </p>
              </div>
            </div>
          )}

          {/* Banner: solenidade aberta para membros */}
          {subst.solene && subst.status === "solicitada" && subst.aberta_para_membros && (
            <p className="text-[11px] text-green-700 dark:text-green-400 flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" />
              Vaga liberada — membros elegíveis foram notificados.
            </p>
          )}

          {/* Ações */}
          {canAct && (
            <div className="flex flex-wrap gap-2 pt-1">
              {/* Liberar vaga para membros (apenas solenidades não abertas) */}
              {subst.solene && subst.status === "solicitada" && !subst.aberta_para_membros && (
                <Button
                  size="sm"
                  className="rounded-xl bg-amber-600 hover:bg-amber-700 text-white"
                  disabled={liberando}
                  onClick={onLiberarVaga}
                  title="Notifica os membros elegíveis do ministério sobre esta vaga"
                >
                  {liberando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
                  Liberar vaga para membros
                </Button>
              )}
              {subst.status === "com_voluntario" && (
                <Button
                  size="sm"
                  className="rounded-xl bg-green-600 hover:bg-green-700 text-white"
                  disabled={saving}
                  onClick={onAprovar}
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  Aprovar troca
                </Button>
              )}
              {["solicitada", "com_voluntario"].includes(subst.status) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl"
                  disabled={saving}
                  onClick={() => onBuscarSubstitutos(subst.escala_id, subst.ministerio_id)}
                >
                  <Users className="h-3.5 w-3.5" />
                  {subst.status === "com_voluntario" ? "Indicar outro" : "Buscar substituto"}
                </Button>
              )}
              {subst.status === "solicitada" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl"
                  disabled={reenviando}
                  onClick={onReenviar}
                  title="Reenviar e-mail de vaga disponível para membros elegíveis do ministério"
                >
                  {reenviando
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <RefreshCw className="h-3.5 w-3.5" />}
                  Reenviar
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="rounded-xl text-destructive border-destructive/30 hover:bg-destructive/10"
                disabled={saving}
                onClick={onRejeitar}
              >
                <XCircle className="h-3.5 w-3.5" />
                Rejeitar
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
