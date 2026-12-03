import { createFileRoute } from "@tanstack/react-router";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect, useMemo } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  Loader2, Calendar, MapPin, CheckCircle2, XCircle,
  CalendarOff, History, ChevronDown, ChevronUp, Plus, X,
  Shield, Users, AlertTriangle, Save, Trash2, CalendarPlus, Clock, UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { useMembroAuth } from "@/hooks/use-membro-auth";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

import { nomeExibicao } from "@/lib/nome";

export const Route = createFileRoute("/portal-membro/escalas")({
  component: PortalMembroEscalas,
  head: () => ({ meta: [{ title: "Escalas — Portal do Servidor" }] }),
});

type IndispItem = {
  id: string; data: string; motivo: string | null;
  tipo: string; hora_inicio: string | null; hora_fim: string | null;
  cancelada: boolean;
};

type HistoricoItem = {
  escala_membro_id: string;
  status: string;
  titulo: string;
  data: string;
  ministerio_nome: string;
  ministerio_cor: string;
  pontos: number | null;
  cancelada?: boolean;
};

type MembroEscalado = {
  id: string;
  membro_id: string;
  ministerio_id: string;
  ministerio_nome: string;
  ministerio_cor: string;
  ministerio_categoria: string | null;
  nome: string;
  status: string;
  justificativa: string | null;
  recusado_em: string | null;
  prazo_recusa_horas: number | null;
  prazo_recusa_expirado: boolean;
  /** Substituição em andamento desta vaga (só vem preenchida na vaga do próprio membro). */
  substituicao_status: string | null;
  substituto_indicado_nome: string | null;
};

type EscalaPublicada = {
  id: string;
  titulo: string;
  data: string;
  hora_inicio: string | null;
  hora_fim: string | null;
  local: string | null;
  solene: boolean;
  tem_adoracao: boolean;
  observacoes: string | null;
  membrosEscalados: MembroEscalado[];
};

type CoordMembro = {
  escala_membro_id: string;
  membro_id: string;
  nome: string;
  status: string;
  registrado_por_nome: string | null;
  registrado_em: string | null;
};

type CoordEscala = {
  escala_id: string;
  titulo: string;
  data: string;
  hora_inicio: string | null;
  membros: CoordMembro[];
};

const STATUS_LABEL: Record<string, string> = {
  pendente: "Aguardando",
  confirmado: "Confirmado",
  recusado: "Recusado",
  ausente: "Ausente",
  presente: "Presente",
  faltou: "Faltou",
  justificou: "Justificou",
  atrasado: "Atrasado",
};

const TIPOS_OCORRENCIA = [
  { value: "atraso",                label: "Atraso" },
  { value: "ausencia",              label: "Ausência injustificada" },
  { value: "comportamento",         label: "Comportamento inadequado" },
  { value: "troca_funcao",          label: "Troca de função" },
  { value: "problema_liturgico",    label: "Problema litúrgico" },
  { value: "observacao_pastoral",   label: "Observação pastoral" },
];

// Group members by categoria → ministerio for the portal card
type GroupedCategoria = {
  categoria: string | null;
  ministerios: { ministerio_nome: string; ministerio_cor: string; membros: MembroEscalado[] }[];
};

function groupByCategoria(membros: MembroEscalado[]): GroupedCategoria[] {
  const catMap = new Map<string, Map<string, { cor: string; membros: MembroEscalado[] }>>();
  for (const m of membros) {
    const cat = m.ministerio_categoria ?? "";
    const min = m.ministerio_nome;
    if (!catMap.has(cat)) catMap.set(cat, new Map());
    const minMap = catMap.get(cat)!;
    if (!minMap.has(min)) minMap.set(min, { cor: m.ministerio_cor, membros: [] });
    minMap.get(min)!.membros.push(m);
  }
  return Array.from(catMap.entries()).map(([cat, minMap]) => ({
    categoria: cat || null,
    ministerios: Array.from(minMap.entries()).map(([nome, { cor, membros }]) => ({
      ministerio_nome: nome,
      ministerio_cor: cor,
      membros,
    })),
  }));
}

function PortalMembroEscalas() {
  const { membro, isAdministrador } = useMembroAuth();
  const qc = useQueryClient();
  const [somenteMinha, setSomenteMinha] = useState(false);
  const [sugestaoModal, setSugestaoModal] = useState<{ substituicao_id: string; ministerio_id: string } | null>(null);
  const [sugestaoSearch, setSugestaoSearch] = useState("");
  const [sugestaoSelecionado, setSugestaoSelecionado] = useState<{ id: string; nome: string } | null>(null);
  // Menos de 48h: em vez de recusar, o membro indica quem vai no lugar (a coordenação aprova)
  const [indicarModal, setIndicarModal] = useState<{ escala_membro_id: string; escala: EscalaPublicada; ministerio_nome: string } | null>(null);
  const [indicarSearch, setIndicarSearch] = useState("");
  const [indicarSelecionado, setIndicarSelecionado] = useState<{ id: string; nome: string } | null>(null);
  const [indicarMotivo, setIndicarMotivo] = useState("");

  // ── Realtime ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!membro?.id || !membro?.paroquia_id) return;

    const channel = supabase
      .channel(`pm-escalas-rt-${membro.id}`)
      // Qualquer alteração em escala_membros (qualquer membro) → atualiza lista completa
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "escala_membros",
      }, () => {
        qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro.paroquia_id] });
        qc.invalidateQueries({ queryKey: ["pm-coord-escalas"] });
        qc.invalidateQueries({ queryKey: ["pm-historico", membro.id] });
        qc.invalidateQueries({ queryKey: ["portal-home-escalas", membro.id] });
      })
      // Alterações nas escalas da paróquia (status, criação, exclusão)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "escalas",
        filter: `paroquia_id=eq.${membro.paroquia_id}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro.paroquia_id] });
        qc.invalidateQueries({ queryKey: ["pm-coord-escalas", membro.id] });
        qc.invalidateQueries({ queryKey: ["portal-home-escalas", membro.id] });
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [membro?.id, membro?.paroquia_id, qc]);

  // ── Regras da paróquia ────────────────────────────────────────────────
  const { data: paroquiaRegras } = useQuery<{ confirmacaoAtiva: boolean; substituicaoAtiva: boolean; diasAntecedencia: number }>({
    queryKey: ["pm-config-regras", membro?.paroquia_id],
    enabled: !!membro?.paroquia_id,
    queryFn: async () => {
      const [configRes, paroquiaRes] = await Promise.all([
        anyDb
          .from("paroquia_config_escalas")
          .select("confirmacao_ativa, substituicao_ativa")
          .eq("paroquia_id", membro!.paroquia_id)
          .maybeSingle(),
        supabase
          .from("paroquias")
          .select("regras_escala")
          .eq("id", membro!.paroquia_id)
          .maybeSingle(),
      ]);
      const regras = (paroquiaRes.data?.regras_escala as Record<string, unknown>) ?? {};
      return {
        confirmacaoAtiva: configRes.data?.confirmacao_ativa ?? (regras.confirmacao_escala_ativa as boolean) ?? false,
        substituicaoAtiva: configRes.data?.substituicao_ativa ?? false,
        diasAntecedencia: (regras.dias_antecedencia_indisp as number) ?? 0,
      };
    },
  });
  const confirmacaoAtiva = paroquiaRegras?.confirmacaoAtiva ?? false;
  const substituicaoAtiva = paroquiaRegras?.substituicaoAtiva ?? false;
  const diasAntecedencia = paroquiaRegras?.diasAntecedencia ?? 0;

  // ── Todas as escalas publicadas da paróquia ───────────────────────────
  // Usa RPC SECURITY DEFINER para contornar a cadeia de RLS frágil em escalas/escala_membros.
  const { data: todasEscalas = [], isLoading: loadingTodas } = useQuery<EscalaPublicada[]>({
    queryKey: ["pm-todas-escalas", membro?.paroquia_id],
    enabled: !!membro?.paroquia_id,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("portal_membro_get_escalas_publicadas");
      if (error) throw error;
      return (data ?? []).map((row: any): EscalaPublicada => ({
        id: row.id,
        titulo: row.titulo,
        data: row.data,
        hora_inicio: row.hora_inicio,
        hora_fim: row.hora_fim,
        local: row.local,
        solene: row.solene ?? false,
        tem_adoracao: row.tem_adoracao ?? false,
        observacoes: row.observacoes ?? null,
        membrosEscalados: (row.escala_membros ?? []).map((em: any): MembroEscalado => ({
          id: em.id,
          membro_id: em.membro_id,
          ministerio_id: em.ministerio_id ?? "",
          ministerio_nome: em.ministerios?.nome ?? "—",
          ministerio_cor: em.ministerios?.cor ?? "#6B7280",
          ministerio_categoria: em.ministerios?.categoria ?? null,
          nome: em.membros?.nome ?? "—",
          status: em.status,
          justificativa: em.justificativa ?? null,
          recusado_em: em.recusado_em ?? null,
          prazo_recusa_horas: em.prazo_recusa_horas ?? null,
          prazo_recusa_expirado: em.prazo_recusa_expirado ?? false,
          substituicao_status: em.substituicao_status ?? null,
          substituto_indicado_nome: em.substituto_indicado_nome ?? null,
        })),
      }));
    },
  });

  const { data: indisps = [], isLoading: loadingIndisps } = useQuery<IndispItem[]>({
    queryKey: ["pm-indisps", membro?.id],
    enabled: !!membro?.id,
    queryFn: async () => {
      const { data, error } = await anyDb
        .from("indisponibilidades")
        .select("id, data, motivo, tipo, hora_inicio, hora_fim, cancelada")
        .eq("membro_id", membro!.id)
        .eq("cancelada", false)
        .gte("data", new Date().toISOString().slice(0, 10))
        .order("data");
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        id: r.id, data: r.data, motivo: r.motivo,
        tipo: r.tipo ?? "dia", hora_inicio: r.hora_inicio ?? null,
        hora_fim: r.hora_fim ?? null, cancelada: r.cancelada ?? false,
      }));
    },
  });

  const { data: historico = [], isLoading: loadingHistorico } = useQuery<HistoricoItem[]>({
    queryKey: ["pm-historico", membro?.id],
    enabled: !!membro?.id,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("portal_membro_get_historico");
      if (error) throw error;
      return (data as any[] ?? []).map((row: any) => ({
        escala_membro_id: row.escala_membro_id,
        status: row.status,
        titulo: row.titulo,
        data: row.data,
        ministerio_nome: row.ministerio_nome ?? "—",
        ministerio_cor: row.ministerio_cor ?? "#6B7280",
        pontos: row.pontos ?? null,
      }));
    },
  });

  const { data: escalasCanceladas = [] } = useQuery<HistoricoItem[]>({
    queryKey: ["pm-escalas-canceladas", membro?.id],
    enabled: !!membro?.id,
    queryFn: async () => {
      const { data, error } = await anyDb
        .from("escala_membros")
        .select(`id, status, escalas!inner(titulo, data, status), ministerios(nome, cor)`)
        .eq("membro_id", membro!.id)
        .or("ativo.is.null,ativo.eq.true" as any)
        .eq("escalas.status", "cancelada")
        .order("escalas.data", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []).map((row: any) => ({
        escala_membro_id: row.id,
        status: row.status,
        titulo: row.escalas.titulo,
        data: row.escalas.data,
        ministerio_nome: row.ministerios?.nome ?? "—",
        ministerio_cor: row.ministerios?.cor ?? "#6B7280",
        pontos: null,
        cancelada: true,
      }));
    },
  });

  // ── Coordenação / Administrador ───────────────────────────────────────
  // isAdministrador vem do hook (role "auxiliar" — Nível 2).
  // Também verifica tabela coordenadores para membros designados manualmente.
  const { data: isInCoordTable = false } = useQuery<boolean>({
    queryKey: ["pm-is-coord-table", membro?.id, membro?.paroquia_id],
    enabled: !!membro?.id && !!membro?.paroquia_id && !isAdministrador,
    queryFn: async () => {
      const { data } = await anyDb
        .from("coordenadores")
        .select("id")
        .eq("membro_id", membro!.id)
        .eq("paroquia_id", membro!.paroquia_id)
        .eq("ativo", true)
        .maybeSingle();
      return !!data;
    },
  });

  const isCoordinator = isAdministrador || isInCoordTable;

  // Secretário (auxiliar): pode registrar presença das próprias escalas.
  // Vice/Coordenação: pode ver e registrar presença de TODAS as escalas da paróquia.
  const isSecretario = isAdministrador && !isInCoordTable;

  const { data: coordEscalas = [], isLoading: loadingCoord } = useQuery<CoordEscala[]>({
    queryKey: ["pm-coord-escalas", membro?.paroquia_id, membro?.id, isSecretario],
    enabled: isCoordinator && !!membro?.paroquia_id && !!membro?.id,
    queryFn: async () => {
      const noventa = new Date();
      noventa.setDate(noventa.getDate() - 90);
      const noveStr = noventa.toISOString().slice(0, 10);

      let escalasData: any[];
      let allRows: any[];

      // Tenta select com colunas de rastreio (migration 107).
      // Se as colunas não existirem ainda, cai no fallback sem elas.
      const EM_SELECT_FULL = "id, status, escala_id, membro_id, presenca_registrada_em, membros!membro_id(id, nome), registrado_por:presenca_registrada_por(nome)";
      const EM_SELECT_BASIC = "id, status, escala_id, membro_id, membros!membro_id(id, nome)";

      async function fetchEscalaMembros(ids: string[]) {
        const full = await anyDb
          .from("escala_membros")
          .select(EM_SELECT_FULL)
          .in("escala_id", ids)
          .or("ativo.is.null,ativo.eq.true");
        if (!full.error) return full.data ?? [];
        // Fallback: sem colunas de rastreio
        const basic = await anyDb
          .from("escala_membros")
          .select(EM_SELECT_BASIC)
          .in("escala_id", ids)
          .or("ativo.is.null,ativo.eq.true");
        if (basic.error) throw basic.error;
        return basic.data ?? [];
      }

      function mapRow(r: any): CoordMembro {
        return {
          escala_membro_id: r.id,
          membro_id: r.membro_id,
          nome: r.membros?.nome ?? "—",
          status: r.status,
          registrado_por_nome: r.registrado_por?.nome ?? null,
          registrado_em: r.presenca_registrada_em ?? null,
        };
      }

      if (isSecretario) {
        // Secretário: apenas escalas em que ESTÁ ESCALADO, mas vê TODOS os membros
        const { data: myRows, error: e0 } = await anyDb
          .from("escala_membros")
          .select("escala_id")
          .eq("membro_id", membro!.id)
          .or("ativo.is.null,ativo.eq.true");
        if (e0) throw e0;
        if (!myRows?.length) return [];

        const escalaIdsDoSecretario: string[] = myRows.map((r: any) => r.escala_id);
        const { data: escs, error: e1 } = await anyDb
          .from("escalas")
          .select("id, titulo, data, hora_inicio")
          .in("id", escalaIdsDoSecretario)
          .not("status", "in", '("rascunho","cancelada")')
          .gte("data", noveStr)
          .order("data", { ascending: false });
        if (e1) throw e1;
        if (!escs?.length) return [];

        const filteredIds = (escs as any[]).map((e: any) => e.id);
        const todosMembers = await fetchEscalaMembros(filteredIds);

        return (escs as any[]).map((esc: any): CoordEscala => ({
          escala_id: esc.id,
          titulo: esc.titulo,
          data: esc.data,
          hora_inicio: esc.hora_inicio,
          membros: (todosMembers as any[])
            .filter((r: any) => r.escala_id === esc.id)
            .map(mapRow)
            .sort((a: CoordMembro, b: CoordMembro) => a.nome.localeCompare(b.nome, "pt-BR")),
        }));
      }

      // Vice / Coordenação: TODAS as escalas da paróquia (90 dias + futuro)
      const { data: escs, error: e1 } = await anyDb
        .from("escalas")
        .select("id, titulo, data, hora_inicio")
        .eq("paroquia_id", membro!.paroquia_id)
        .not("status", "in", '("rascunho","cancelada")')
        .gte("data", noveStr)
        .order("data", { ascending: false });
      if (e1) throw e1;
      escalasData = escs ?? [];
      if (!escalasData.length) return [];

      const escalaIds: string[] = escalasData.map((e: any) => e.id);
      allRows = await fetchEscalaMembros(escalaIds);

      return escalasData.map((esc: any): CoordEscala => ({
        escala_id: esc.id,
        titulo: esc.titulo,
        data: esc.data,
        hora_inicio: esc.hora_inicio,
        membros: allRows
          .filter((r: any) => r.escala_id === esc.id)
          .map(mapRow)
          .sort((a: CoordMembro, b: CoordMembro) => a.nome.localeCompare(b.nome, "pt-BR")),
      }));
    },
  });

  // ── Preferência de calendário ─────────────────────────────────────────
  const { data: calendarioPref, refetch: refetchCalPref } = useQuery<"google" | "ics" | null>({
    queryKey: ["pm-calendario-pref", membro?.id],
    enabled: !!membro?.id,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const { data } = await anyDb
        .from("membros")
        .select("calendario_preferencia")
        .eq("id", membro!.id)
        .maybeSingle();
      return (data?.calendario_preferencia as "google" | "ics" | null) ?? null;
    },
  });

  const salvarCalPrefMutation = useMutation({
    mutationFn: async (pref: "google" | "ics" | null) => {
      const { error } = await anyDb
        .from("membros")
        .update({ calendario_preferencia: pref })
        .eq("id", membro!.id);
      if (error) throw error;
    },
    onSuccess: () => {
      refetchCalPref();
      toast.success("Preferência de calendário salva.");
    },
    onError: () => toast.error("Erro ao salvar preferência."),
  });

  // ── Mutations ─────────────────────────────────────────────────────────
  const responderMutation = useMutation({
    mutationFn: async (args: {
      escala_membro_id: string; status: string; justificativa?: string;
      escala?: EscalaPublicada; ministerioNome?: string;
    }) => {
      if (args.status === "recusado") {
        const { data, error } = await anyDb.rpc("portal_recusar_escala", {
          p_escala_membro_id: args.escala_membro_id,
          p_motivo: args.justificativa ?? "",
        });
        if (error) throw error;
        if (!data?.success) throw new Error(data?.error ?? "Erro ao registrar recusa");
        // Notifica coordenação por e-mail + WhatsApp se for solenidade
        if (data?.solene && data?.substituicao_id) {
          const substId = data.substituicao_id;
          anyDb.functions.invoke("notificar-substituicao", {
            body: { substituicao_id: substId, acao: "recusa_coord" },
          }).catch(() => {});
          anyDb.functions.invoke("notificar-whatsapp", {
            body: {
              evento: "recusa_escala",
              ref_id: substId,
              paroquia_id: membro?.paroquia_id ?? "",
              dados: {
                escala: args.escala?.titulo ?? "",
                ministerio: args.ministerioNome ?? "",
                membro: membro?.nome ?? "",
                motivo: args.justificativa ?? "",
              },
            },
          }).catch(() => {});
        }
      } else {
        const { error } = await anyDb
          .from("escala_membros")
          .update({ status: args.status, justificativa: args.justificativa ?? null })
          .eq("id", args.escala_membro_id)
          .eq("membro_id", membro!.id);
        if (error) throw error;
      }
    },
    onSuccess: (_data, args) => {
      qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro!.paroquia_id] });
      qc.invalidateQueries({ queryKey: ["portal-home-escalas", membro!.id] });
      qc.invalidateQueries({ queryKey: ["pm-substituicoes", membro!.id] });

      if (args.status === "confirmado" && args.escala && calendarioPref) {
        const minNome = args.ministerioNome ?? "";
        if (calendarioPref === "ics") {
          baixarICS(args.escala, minNome);
        } else if (calendarioPref === "google") {
          window.open(googleCalendarUrl(args.escala, minNome), "_blank", "noopener");
        }
      }

      toast.success(args.status === "recusado" ? "Recusa registrada." : "Presença confirmada.");
      // Oferecer sugestão de substituto após recusa
      if (args.status === "recusado" && (_data as any)?.substituicao_id) {
        const substId = (_data as any).substituicao_id as string;
        anyDb.rpc("portal_get_ministerio_de_escala_membro", {
          p_escala_membro_id: args.escala_membro_id,
        }).then(({ data: minId }: { data: string | null }) => {
          if (minId && substId) {
            setSugestaoModal({ substituicao_id: substId, ministerio_id: minId });
          }
        }).catch(() => {});
      }
    },
    onError: (e: Error) => {
      const msg = e.message === "confirmacao_desativada"
        ? "A coordenação desativou o sistema de confirmação."
        : e.message === "motivo_obrigatorio"
        ? "Informe o motivo da recusa antes de confirmar."
        : e.message === "prazo_expirado" || e.message === "prazo_recusa_expirado"
        ? "O prazo para recusar esta escala já encerrou. Fale com a coordenação."
        : e.message;
      toast.error(msg);
    },
  });

  const addIndispMutation = useMutation({
    mutationFn: async (args: { data: string; motivo: string; tipo: string; hora_inicio: string | null; hora_fim: string | null }) => {
      const { error } = await anyDb
        .from("indisponibilidades")
        .insert({
          paroquia_id: membro!.paroquia_id,
          membro_id: membro!.id,
          data: args.data,
          motivo: args.motivo || null,
          tipo: args.tipo,
          hora_inicio: args.hora_inicio || null,
          hora_fim: args.hora_fim || null,
        });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-indisps", membro!.id] });
      qc.invalidateQueries({ queryKey: ["indisponibilidades", membro!.paroquia_id] });
      toast.success("Indisponibilidade registrada.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addIndispRangeMutation = useMutation({
    mutationFn: async (args: { datas: string[]; motivo: string }) => {
      const rows = args.datas.map((data) => ({
        paroquia_id: membro!.paroquia_id,
        membro_id: membro!.id,
        data,
        motivo: args.motivo || null,
        tipo: "dia",
        hora_inicio: null,
        hora_fim: null,
      }));
      const { error } = await anyDb.from("indisponibilidades").insert(rows);
      if (error) throw error;
    },
    onSuccess: (_data, args) => {
      qc.invalidateQueries({ queryKey: ["pm-indisps", membro!.id] });
      qc.invalidateQueries({ queryKey: ["indisponibilidades", membro!.paroquia_id] });
      toast.success(`${args.datas.length} dia(s) bloqueados com sucesso.`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const removeIndispMutation = useMutation({
    mutationFn: async (indispId: string) => {
      const { error } = await anyDb
        .from("indisponibilidades")
        .delete()
        .eq("id", indispId)
        .eq("membro_id", membro!.id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-indisps", membro!.id] });
      qc.invalidateQueries({ queryKey: ["indisponibilidades", membro!.paroquia_id] });
      toast.success("Indisponibilidade removida.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const salvarPresencasMutation = useMutation({
    mutationFn: async (args: { escala_id: string; updates: { id: string; status: string }[] }) => {
      const { error } = await anyDb.rpc("salvar_presencas_escala", {
        p_escala_id: args.escala_id,
        p_updates: args.updates,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-coord-escalas"] });
      qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro!.paroquia_id] });
      qc.invalidateQueries({ queryKey: ["pm-historico", membro!.id] });
      toast.success("Presenças salvas.");
    },
    onError: (e: Error) => toast.error("Erro ao salvar presenças: " + e.message),
  });

  const updateMembroStatusMutation = useMutation({
    mutationFn: async (args: { escala_id: string; escala_membro_id: string; status: string }) => {
      const { error } = await anyDb.rpc("salvar_presencas_escala", {
        p_escala_id: args.escala_id,
        p_updates: [{ id: args.escala_membro_id, status: args.status }],
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-coord-escalas"] });
      qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro!.paroquia_id] });
      toast.success("Presença atualizada.");
    },
    onError: (e: Error) => toast.error("Erro ao atualizar presença: " + e.message),
  });

  const addOcorrenciaMutation = useMutation({
    mutationFn: async (args: { escala_id: string; tipo: string; descricao: string }) => {
      const { error } = await anyDb
        .from("escala_ocorrencias")
        .insert({
          escala_id: args.escala_id,
          registrado_por: membro!.id,
          tipo: args.tipo,
          descricao: args.descricao,
        });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-ocorrencias", membro!.id] });
      toast.success("Ocorrência registrada.");
    },
    onError: (e: Error) => toast.error("Erro ao registrar ocorrência: " + e.message),
  });

  const pendentes = todasEscalas.filter((esc) =>
    esc.membrosEscalados.some((m) => m.membro_id === membro?.id && m.status === "pendente")
  ).length;

  // ── Sugestão de substituto ────────────────────────────────────────────
  const { data: membrosMinisterio = [] } = useQuery<{ membro_id: string; nome: string }[]>({
    queryKey: ["portal-membros-ministerio", sugestaoModal?.ministerio_id],
    enabled: !!sugestaoModal?.ministerio_id,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("portal_buscar_membros_ministerio", {
        p_ministerio_id: sugestaoModal!.ministerio_id,
      });
      if (error) return [];
      return data ?? [];
    },
  });

  const sugerirMutation = useMutation({
    mutationFn: async ({ substituicao_id, substituto_id }: { substituicao_id: string; substituto_id: string }) => {
      const { data, error } = await anyDb.rpc("portal_sugerir_substituto", {
        p_substituicao_id:        substituicao_id,
        p_substituto_sugerido_id: substituto_id,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro");
      return data;
    },
    onSuccess: () => {
      setSugestaoModal(null);
      setSugestaoSearch("");
      setSugestaoSelecionado(null);
      toast.success("Sugestão enviada. A coordenação receberá para aprovação.");
    },
    onError: () => toast.error("Erro ao enviar sugestão."),
  });

  // ── Indicar substituto (menos de 48h) ─────────────────────────────────
  const fecharIndicar = () => {
    setIndicarModal(null);
    setIndicarSearch("");
    setIndicarSelecionado(null);
    setIndicarMotivo("");
  };

  const { data: substitutosIndicaveis = [], isLoading: loadingIndicaveis } = useQuery<{ membro_id: string; nome: string }[]>({
    queryKey: ["portal-substitutos-escala", indicarModal?.escala_membro_id],
    enabled: !!indicarModal?.escala_membro_id,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("portal_buscar_substitutos_escala", {
        p_escala_membro_id: indicarModal!.escala_membro_id,
      });
      if (error) throw error;
      return data ?? [];
    },
  });

  const indicarMutation = useMutation({
    mutationFn: async (args: { escala_membro_id: string; substituto_id: string; motivo: string }) => {
      const { data, error } = await anyDb.rpc("portal_indicar_substituto", {
        p_escala_membro_id: args.escala_membro_id,
        p_substituto_id:    args.substituto_id,
        p_motivo:           args.motivo,
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error ?? "Erro ao indicar substituto");
      return data as { substituicao_id: string; substituto_nome: string | null };
    },
    onSuccess: (data, args) => {
      qc.invalidateQueries({ queryKey: ["pm-todas-escalas", membro!.paroquia_id] });
      qc.invalidateQueries({ queryKey: ["portal-home-escalas", membro!.id] });
      qc.invalidateQueries({ queryKey: ["pm-substituicoes", membro!.id] });
      toast.success("Pedido enviado. A troca vale depois que a coordenação aprovar.");
      // Avisa a coordenação no WhatsApp (o in-app e o push saem do banco)
      const ctx = indicarModal;
      anyDb.functions.invoke("notificar-whatsapp", {
        body: {
          evento: "nova_substituicao",
          ref_id: data.substituicao_id,
          paroquia_id: membro?.paroquia_id ?? "",
          dados: {
            escala:      ctx?.escala.titulo ?? "",
            ministerio:  ctx?.ministerio_nome ?? "",
            solicitante: membro?.nome ?? "",
            motivo:      `${args.motivo} · Substituto indicado: ${data.substituto_nome ?? "—"} (aguarda aprovação)`,
          },
        },
      }).catch(() => {});
      fecharIndicar();
    },
    onError: (e: Error) => {
      const msg: Record<string, string> = {
        motivo_obrigatorio:       "Informe o motivo.",
        substituicao_ja_ativa:    "Já existe um pedido de substituição para esta escala.",
        fora_do_ministerio:       "Essa pessoa não serve nesta função.",
        ja_escalado_nesta_escala: "Essa pessoa já está escalada nesta celebração.",
        indisponivel_na_data:     "Essa pessoa marcou indisponibilidade nesse dia.",
        membro_invalido:          "Membro não encontrado ou inativo.",
        escala_passada:           "Esta escala já passou.",
        status_invalido:          "Não é possível pedir substituição nesta escala.",
      };
      toast.error(msg[e.message] ?? e.message);
    },
  });

  const indicaveisFiltered = substitutosIndicaveis.filter((m) =>
    !indicarSearch || m.nome.toLowerCase().includes(indicarSearch.toLowerCase())
  );

  const membrosFiltered = membrosMinisterio.filter((m) =>
    !sugestaoSearch || m.nome.toLowerCase().includes(sugestaoSearch.toLowerCase())
  );

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 pb-24 lg:px-6">
      <Tabs defaultValue={isCoordinator ? "coordenacao" : "escalas"}>
        <TabsList className="w-full mb-5 h-auto p-1 gap-0.5 bg-muted/60 rounded-xl overflow-x-auto flex-nowrap">
          {isCoordinator && (
            <TabsTrigger value="coordenacao" className="flex-1 min-w-[80px] rounded-lg py-1.5 text-xs sm:text-sm flex items-center gap-1 whitespace-nowrap">
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Sacristia</span>
              <span className="sm:hidden">Sacristia</span>
            </TabsTrigger>
          )}
          <TabsTrigger value="escalas" className="flex-1 min-w-[70px] rounded-lg py-1.5 text-xs sm:text-sm whitespace-nowrap">
            Escalas
            {pendentes > 0 && (
              <span className="ml-1.5 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-amber-500 text-white text-[9px] font-bold px-1.5">
                {pendentes}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="indisponivel" className="flex-1 min-w-[80px] rounded-lg py-1.5 text-xs sm:text-sm whitespace-nowrap">Indisponível</TabsTrigger>
          <TabsTrigger value="historico" className="flex-1 min-w-[70px] rounded-lg py-1.5 text-xs sm:text-sm whitespace-nowrap">Histórico</TabsTrigger>
        </TabsList>

        {/* ── Tab: Coordenação ── */}
        {isCoordinator && (
          <TabsContent value="coordenacao">
            <CoordinatorTab
              coordEscalas={coordEscalas}
              loading={loadingCoord}
              membroId={membro?.id ?? ""}
              isSecretario={isSecretario}
              savingPresencas={salvarPresencasMutation.isPending}
              savingOcorrencia={addOcorrenciaMutation.isPending}
              onSavePresencas={(escala_id, updates) =>
                salvarPresencasMutation.mutate({ escala_id, updates })
              }
              onAddOcorrencia={(escala_id, tipo, descricao) =>
                addOcorrenciaMutation.mutate({ escala_id, tipo, descricao })
              }
            />
          </TabsContent>
        )}

        {/* ── Tab: Escalas ── */}
        <TabsContent value="escalas" className="space-y-3">

          {/* Preferência de calendário */}
          <CalendarioPreferenciaCard
            pref={calendarioPref ?? null}
            saving={salvarCalPrefMutation.isPending}
            onSave={(p) => salvarCalPrefMutation.mutate(p)}
          />

          {/* Filtro de escalas */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSomenteMinha(false)}
              className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition ${
                !somenteMinha
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              Todas as escalas
            </button>
            <button
              type="button"
              onClick={() => setSomenteMinha(true)}
              className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition ${
                somenteMinha
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              Minhas escalas
            </button>
          </div>

          {loadingTodas ? (
            <div className="space-y-2.5 mt-2">
              {[1,2,3].map(i => (
                <div key={i} className="h-24 rounded-2xl bg-muted/50 animate-pulse" />
              ))}
            </div>
          ) : todasEscalas.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-icon"><Calendar className="h-5 w-5" /></div>
              <p className="empty-state-title">Nenhuma escala publicada</p>
              <p className="empty-state-desc">As escalas publicadas pela coordenação aparecerão aqui.</p>
            </div>
          ) : (() => {
            const escalasVisiveis = somenteMinha
              ? todasEscalas.filter((esc) =>
                  esc.membrosEscalados.some((m) => m.membro_id === membro?.id)
                )
              : todasEscalas;

            if (somenteMinha && escalasVisiveis.length === 0) {
              return (
                <div className="rounded-3xl border border-dashed border-border p-10 text-center">
                  <Calendar className="h-8 w-8 mx-auto text-muted-foreground mb-3" />
                  <p className="text-sm text-muted-foreground">Você não está escalado em nenhuma escala publicada.</p>
                </div>
              );
            }

            // Ordena client-side por data + hora_inicio numérico (evita bug de zero-padding)
            const toMin = (h: string | null) => {
              if (!h) return 0;
              const [hh, mm] = h.split(":").map(Number);
              return (hh || 0) * 60 + (mm || 0);
            };
            const sorted = [...escalasVisiveis].sort((a, b) =>
              a.data !== b.data
                ? a.data.localeCompare(b.data)
                : toMin(a.hora_inicio) - toMin(b.hora_inicio)
            );

            // Agrupa por data para separadores de dia da semana
            const DIAS = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
            const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
            let lastDate = "";

            return (
              <div className="space-y-1">
                {sorted.map((esc) => {
                  const isNewDate = esc.data !== lastDate;
                  if (isNewDate) lastDate = esc.data;
                  const [y, mo, d] = esc.data.split("-").map(Number);
                  const dow = new Date(y, mo - 1, d).getDay();
                  return (
                    <div key={esc.id}>
                      {isNewDate && (
                        <div className="flex items-center gap-3 pt-4 pb-1 first:pt-0">
                          <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/60 whitespace-nowrap">
                            {DIAS[dow]} · {d} {MESES[mo - 1]}
                          </span>
                          <div className="flex-1 h-px bg-border/60" />
                        </div>
                      )}
                      <div className="mb-2">
                        <EscalaPortalCard
                          escala={esc}
                          confirmacaoAtiva={confirmacaoAtiva}
                          membroId={membro!.id}
                          isAdministrador={isCoordinator}
                          onResponder={(escala_membro_id, status, justificativa, ministerioNome) =>
                            responderMutation.mutate({ escala_membro_id, status, justificativa, escala: esc, ministerioNome })
                          }
                          onUpdateMemberStatus={(id, status) =>
                            updateMembroStatusMutation.mutate({ escala_id: esc.id, escala_membro_id: id, status })
                          }
                          onIndicarSubstituto={(escala_membro_id, ministerioNome) =>
                            setIndicarModal({ escala_membro_id, escala: esc, ministerio_nome: ministerioNome })
                          }
                          saving={responderMutation.isPending}
                          savingStatus={updateMembroStatusMutation.isPending}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </TabsContent>

        {/* ── Tab: Indisponível ── */}
        <TabsContent value="indisponivel">
          <IndisponibilidadeTab
            indisps={indisps}
            loading={loadingIndisps}
            diasAntecedencia={diasAntecedencia}
            onAdd={(data, motivo, tipo, hora_inicio, hora_fim) =>
              addIndispMutation.mutate({ data, motivo, tipo, hora_inicio, hora_fim })
            }
            onAddRange={(datas, motivo) =>
              addIndispRangeMutation.mutate({ datas, motivo })
            }
            onRemove={(id) => removeIndispMutation.mutate(id)}
            saving={addIndispMutation.isPending || addIndispRangeMutation.isPending}
          />
        </TabsContent>

        {/* ── Tab: Histórico ── */}
        <TabsContent value="historico">
          <HistoricoTab historico={historico} loading={loadingHistorico} />
        </TabsContent>
      </Tabs>

      {/* Dialog: indicar substituto (menos de 48h — no lugar da recusa) */}
      <Dialog open={!!indicarModal} onOpenChange={(o) => { if (!o) fecharIndicar(); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Quem vai no seu lugar?</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Faltam menos de {indicarModal?.escala.membrosEscalados.find((m) => m.id === indicarModal?.escala_membro_id)?.prazo_recusa_horas ?? 48}h
            para <span className="font-medium text-foreground">{indicarModal?.escala.titulo}</span>, então não é mais possível recusar.
            Indique quem vai no seu lugar. A troca só vale depois que a coordenação aprovar; até lá, você continua escalado.
          </p>
          <Input
            placeholder="Buscar por nome…"
            value={indicarSearch}
            onChange={(e) => { setIndicarSearch(e.target.value); setIndicarSelecionado(null); }}
          />
          {indicarSelecionado ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2.5">
              <p className="text-sm font-medium">{indicarSelecionado.nome}</p>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setIndicarSelecionado(null)}>Trocar</Button>
            </div>
          ) : (
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {loadingIndicaveis && (
                <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
              )}
              {indicaveisFiltered.slice(0, 20).map((m) => (
                <button
                  key={m.membro_id}
                  onClick={() => setIndicarSelecionado({ id: m.membro_id, nome: m.nome })}
                  className="w-full text-left rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted/50 transition-colors"
                >
                  {m.nome}
                </button>
              ))}
              {!loadingIndicaveis && indicaveisFiltered.length === 0 && (
                <p className="text-xs text-muted-foreground text-center py-3">
                  {indicarSearch ? "Nenhum membro encontrado." : "Ninguém disponível nesta função para essa data. Fale com a coordenação."}
                </p>
              )}
            </div>
          )}
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Motivo <span className="text-destructive">(obrigatório)</span></p>
            <textarea
              className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring resize-none"
              placeholder="Ex: compromisso de trabalho, viagem em família…"
              rows={2}
              value={indicarMotivo}
              onChange={(e) => setIndicarMotivo(e.target.value)}
            />
            {indicarMotivo.trim().length > 0 && indicarMotivo.trim().length < 10 && (
              <p className="text-[11px] text-destructive">Digite ao menos 10 caracteres.</p>
            )}
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button
              className="flex-1"
              disabled={!indicarSelecionado || indicarMotivo.trim().length < 10 || indicarMutation.isPending}
              onClick={() => indicarModal && indicarSelecionado && indicarMutation.mutate({
                escala_membro_id: indicarModal.escala_membro_id,
                substituto_id:    indicarSelecionado.id,
                motivo:           indicarMotivo.trim(),
              })}
            >
              {indicarMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Enviar para aprovação
            </Button>
            <Button variant="ghost" onClick={fecharIndicar}>Cancelar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: sugerir substituto após recusa */}
      <Dialog open={!!sugestaoModal} onOpenChange={(o) => { if (!o) { setSugestaoModal(null); setSugestaoSearch(""); setSugestaoSelecionado(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Você já tem alguém em mente?</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Sugira um colega de ministério para substituí-lo. A coordenação precisará aprovar.
          </p>
          <Input
            placeholder="Buscar por nome…"
            value={sugestaoSearch}
            onChange={(e) => { setSugestaoSearch(e.target.value); setSugestaoSelecionado(null); }}
            autoFocus
          />
          {sugestaoSelecionado ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2.5">
              <p className="text-sm font-medium">{sugestaoSelecionado.nome}</p>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setSugestaoSelecionado(null)}>Trocar</Button>
            </div>
          ) : (
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {membrosFiltered.slice(0, 10).map((m) => (
                <button
                  key={m.membro_id}
                  onClick={() => setSugestaoSelecionado({ id: m.membro_id, nome: m.nome })}
                  className="w-full text-left rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted/50 transition-colors"
                >
                  {m.nome}
                </button>
              ))}
              {membrosFiltered.length === 0 && sugestaoSearch && (
                <p className="text-xs text-muted-foreground text-center py-3">Nenhum membro encontrado.</p>
              )}
            </div>
          )}
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button
              className="flex-1"
              disabled={!sugestaoSelecionado || sugerirMutation.isPending}
              onClick={() => sugestaoModal && sugestaoSelecionado && sugerirMutation.mutate({ substituicao_id: sugestaoModal.substituicao_id, substituto_id: sugestaoSelecionado.id })}
            >
              {sugerirMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Sugerir {sugestaoSelecionado?.nome.split(" ")[0]}
            </Button>
            <Button variant="ghost" onClick={() => { setSugestaoModal(null); setSugestaoSearch(""); setSugestaoSelecionado(null); }}>
              Pular
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Calendário helpers ────────────────────────────────────────────────

function formatIcsDate(dateStr: string, horaStr: string | null): string {
  const [y, mo, d] = dateStr.split("-");
  if (!horaStr) return `${y}${mo}${d}`;
  const [h, m] = horaStr.replace(/:/g, "").padEnd(4, "0").match(/.{2}/g)!;
  // UTC-3 → UTC
  let hUtc = parseInt(h, 10) + 3;
  let dUtc = parseInt(d, 10);
  if (hUtc >= 24) { hUtc -= 24; dUtc += 1; }
  return `${y}${mo}${String(dUtc).padStart(2, "0")}T${String(hUtc).padStart(2, "0")}${m}00Z`;
}

function gerarICS(escala: EscalaPublicada, ministerioNome: string): string {
  const dtStart = formatIcsDate(escala.data, escala.hora_inicio);
  const dtEnd   = formatIcsDate(escala.data, escala.hora_fim ?? escala.hora_inicio);
  const isAllDay = !escala.hora_inicio;
  const uid = `escala-${escala.id}@lumenpastoral`;
  const summary = escala.titulo.replace(/[,;\\]/g, "");
  const desc = ministerioNome ? `Função: ${ministerioNome}` : "";
  const loc  = escala.local ?? "";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Lumen Pastoral//Portal do Servidor//PT",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    isAllDay ? `DTSTART;VALUE=DATE:${dtStart}` : `DTSTART:${dtStart}`,
    isAllDay ? `DTEND;VALUE=DATE:${dtEnd}`     : `DTEND:${dtEnd}`,
    desc ? `DESCRIPTION:${desc}` : "",
    loc  ? `LOCATION:${loc}`     : "",
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean);
  return lines.join("\r\n");
}

function baixarICS(escala: EscalaPublicada, ministerioNome: string) {
  const content = gerarICS(escala, ministerioNome);
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = `escala-${escala.data}.ics`;
  a.click();
  URL.revokeObjectURL(url);
}

function googleCalendarUrl(escala: EscalaPublicada, ministerioNome: string): string {
  const fmt = (s: string) => s.replace(/[-:]/g, "");
  const dtStart = escala.hora_inicio
    ? `${fmt(escala.data)}T${fmt(escala.hora_inicio)}00`
    : fmt(escala.data);
  const dtEnd = (escala.hora_fim ?? escala.hora_inicio)
    ? `${fmt(escala.data)}T${fmt(escala.hora_fim ?? escala.hora_inicio!)}00`
    : fmt(escala.data);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text:   escala.titulo,
    dates:  `${dtStart}/${dtEnd}`,
    details: ministerioNome ? `Função: ${ministerioNome}` : "",
    location: escala.local ?? "",
  });
  return `https://www.google.com/calendar/render?${params.toString()}`;
}

// ── CalendarioPreferenciaCard ─────────────────────────────────────────

function CalendarioPreferenciaCard({
  pref, saving, onSave,
}: {
  pref: "google" | "ics" | null;
  saving: boolean;
  onSave: (p: "google" | "ics" | null) => void;
}) {
  const [open, setOpen] = useState(!pref);

  if (!open && pref) {
    return (
      <div className="flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-2">
          <CalendarPlus className="h-4 w-4 text-primary shrink-0" />
          <span className="text-sm font-medium">Calendário:</span>
          <span className="text-sm text-muted-foreground">
            {pref === "google" ? "Google Agenda" : "iOS / iCal"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-xs text-muted-foreground hover:text-foreground underline"
        >
          Alterar
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-primary/30 bg-primary/5 px-4 py-4 space-y-3">
      <div className="flex items-center gap-2">
        <CalendarPlus className="h-4 w-4 text-primary shrink-0" />
        <p className="text-sm font-semibold">Onde salvar suas escalas?</p>
      </div>
      <p className="text-xs text-muted-foreground">
        Ao confirmar presença, o evento será adicionado automaticamente ao seu calendário.
      </p>
      <div className="grid grid-cols-2 gap-2">
        {([
          { value: "google", label: "Google Agenda", icon: "🗓️" },
          { value: "ics",    label: "iOS / iCal",    icon: "📅" },
        ] as const).map((opt) => (
          <button
            key={opt.value}
            type="button"
            disabled={saving}
            onClick={() => { onSave(opt.value); setOpen(false); }}
            className={`flex items-center gap-2 rounded-xl border px-3 py-3 text-sm font-medium transition ${
              pref === opt.value
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background border-border hover:border-primary/50"
            }`}
          >
            <span>{opt.icon}</span>
            {opt.label}
          </button>
        ))}
      </div>
      {pref && (
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="w-full text-xs text-muted-foreground hover:text-foreground"
        >
          Cancelar
        </button>
      )}
    </div>
  );
}

// ── EscalaPortalCard ──────────────────────────────────────────────────

function EscalaPortalCard({
  escala, confirmacaoAtiva, membroId, isAdministrador,
  onResponder, onUpdateMemberStatus, onIndicarSubstituto, saving, savingStatus,
}: {
  escala: EscalaPublicada;
  confirmacaoAtiva: boolean;
  membroId: string;
  isAdministrador: boolean;
  onResponder: (escala_membro_id: string, status: string, justificativa?: string, ministerioNome?: string) => void;
  onUpdateMemberStatus: (escala_membro_id: string, status: string) => void;
  onIndicarSubstituto: (escala_membro_id: string, ministerioNome: string) => void;
  saving: boolean;
  savingStatus: boolean;
}) {
  const [recusando, setRecusando] = useState(false);
  const [justificativa, setJustificativa] = useState("");
  const [showPresenca, setShowPresenca] = useState(false);
  const [showMembros, setShowMembros] = useState(false);

  const myMembro = escala.membrosEscalados.find((m) => m.membro_id === membroId);
  const isAssigned   = !!myMembro;
  const isPendente   = myMembro?.status === "pendente";
  const isConfirmado = myMembro?.status === "confirmado";
  const isRecusado   = myMembro?.status === "recusado";
  const prazoExpirado = myMembro?.prazo_recusa_expirado ?? false;
  const substituicaoEmAndamento = myMembro?.substituicao_status ?? null;
  // Menos de 48h: não recusa mais; só pode indicar quem vai no lugar
  const podeIndicar = !!myMembro && prazoExpirado && !substituicaoEmAndamento && (isPendente || isConfirmado);

  const dateObj    = new Date(escala.data + "T12:00:00");
  const dayNum     = format(dateObj, "d");
  const monthStr   = format(dateObj, "MMM", { locale: ptBR });
  const weekdayStr = format(dateObj, "EEEE", { locale: ptBR });

  const minColor = myMembro?.ministerio_cor ?? null;
  const grouped  = groupByCategoria(escala.membrosEscalados);

  const PRESENCE_STATUSES = [
    { value: "presente",   label: "Presente",   active: "bg-green-500 text-white border-green-500",  idle: "text-green-700 dark:text-green-400 bg-green-500/10 hover:bg-green-500/20 border-green-400/30" },
    { value: "faltou",     label: "Faltou",     active: "bg-red-500 text-white border-red-500",      idle: "text-red-600 dark:text-red-400 bg-red-500/10 hover:bg-red-500/20 border-red-400/30" },
    { value: "atrasado",   label: "Atrasou",    active: "bg-orange-500 text-white border-orange-500",idle: "text-orange-700 dark:text-orange-400 bg-orange-500/10 hover:bg-orange-500/20 border-orange-400/30" },
    { value: "justificou", label: "Justificou", active: "bg-amber-500 text-white border-amber-500",  idle: "text-amber-700 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 border-amber-400/30" },
  ] as const;

  function isActivePresence(s: string, current: string) {
    if (s === "presente")   return current === "presente"   || current === "confirmado";
    if (s === "faltou")     return current === "faltou"     || current === "ausente";
    if (s === "atrasado")   return current === "atrasado";
    if (s === "justificou") return current === "justificou" || current === "recusado";
    return false;
  }

  return (
    <div
      className={`rounded-2xl border bg-card overflow-hidden transition ${
        isAssigned
          ? isPendente
            ? "border-amber-300/50 dark:border-amber-600/40"
            : "border-border"
          : "border-border/40 opacity-80"
      }`}
      style={isAssigned && minColor ? { borderLeftColor: minColor, borderLeftWidth: "4px" } : {}}
    >
      {/* ── Header ── */}
      <div className="p-4">
        <div className="flex items-start gap-3">

          {/* Bolha de data */}
          <div
            className="flex flex-col items-center justify-center rounded-xl shrink-0 px-3 py-2 min-w-[52px] text-center"
            style={isAssigned && minColor
              ? { backgroundColor: minColor + "20" }
              : { backgroundColor: "hsl(var(--muted))" }}
          >
            <span
              className="text-2xl font-bold leading-none font-serif"
              style={isAssigned && minColor ? { color: minColor } : {}}
            >{dayNum}</span>
            <span
              className="text-[10px] uppercase tracking-wide capitalize mt-0.5"
              style={isAssigned && minColor ? { color: minColor } : { color: "var(--muted-foreground)" }}
            >{monthStr}</span>
          </div>

          {/* Conteúdo */}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                  {escala.solene && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 border border-amber-500/25 font-medium">Solene</span>
                  )}
                  {escala.tem_adoracao && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-purple-500/15 text-purple-600 border border-purple-500/25 font-medium">Adoração</span>
                  )}
                </div>
                <p className="font-semibold text-sm leading-snug">{escala.titulo}</p>
                <p className="text-xs text-muted-foreground capitalize mt-0.5">
                  {weekdayStr}
                  {escala.hora_inicio && ` · ${escala.hora_inicio.slice(0, 5)}`}
                  {escala.hora_fim && `–${escala.hora_fim.slice(0, 5)}`}
                </p>
                {escala.local && (
                  <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                    <MapPin className="h-3 w-3 shrink-0" />{escala.local}
                  </p>
                )}
              </div>

              {myMembro && (
                <StatusBadge status={myMembro.status} showDot />
              )}
            </div>

            {/* Minha função */}
            {myMembro && (
              <div className="mt-2 flex items-center gap-1.5 text-xs">
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: myMembro.ministerio_cor }} />
                <span className="text-muted-foreground/70">Função:</span>
                <span className="font-semibold" style={{ color: myMembro.ministerio_cor }}>
                  {myMembro.ministerio_nome}
                </span>
              </div>
            )}

            {/* Rodapé: progress bar + contagem + botão de presença */}
            <div className="mt-3 space-y-2">
              {/* Progress bar de presenças confirmadas */}
              {escala.membrosEscalados.length > 0 && (() => {
                const confirmados = escala.membrosEscalados.filter(
                  (m) => m.status === "confirmado" || m.status === "presente"
                ).length;
                const total = escala.membrosEscalados.length;
                const pct = total > 0 ? confirmados / total : 0;
                return (
                  <div className="flex items-center gap-2">
                    <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${pct >= 1 ? "bg-green-500" : pct >= 0.5 ? "bg-amber-400" : "bg-muted-foreground/30"}`}
                        style={{ width: `${Math.round(pct * 100)}%` }}
                      />
                    </div>
                    <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                      {confirmados}/{total}
                    </span>
                    {isAdministrador && isAssigned && (
                      <button
                        onClick={() => setShowPresenca(v => !v)}
                        className={`inline-flex items-center gap-1 text-[11px] font-semibold rounded-lg px-2.5 py-1.5 border transition ${
                          showPresenca
                            ? "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-300/50"
                            : "border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                        }`}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Presenças
                        {showPresenca ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      </div>

      {/* ── Confirmar / Recusar ── */}
      {myMembro && isPendente && confirmacaoAtiva && !recusando && (
        <div className="border-t border-border/40 px-4 py-3 flex gap-2 flex-col">
          <div className="flex gap-2">
            <Button
              size="sm"
              className="flex-1 bg-green-600 hover:bg-green-700 text-white rounded-xl"
              disabled={saving}
              onClick={() => onResponder(myMembro.id, "confirmado", undefined, myMembro.ministerio_nome)}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Confirmar
            </Button>
            {!prazoExpirado ? (
              <Button
                size="sm"
                variant="outline"
                className="text-destructive border-destructive/30 hover:bg-destructive/10 rounded-xl"
                onClick={() => setRecusando(true)}
              >
                <XCircle className="h-3.5 w-3.5" />
                Recusar
              </Button>
            ) : podeIndicar ? (
              <Button
                size="sm"
                variant="outline"
                className="rounded-xl"
                onClick={() => onIndicarSubstituto(myMembro.id, myMembro.ministerio_nome)}
              >
                <UserPlus className="h-3.5 w-3.5" />
                Indicar substituto
              </Button>
            ) : null}
          </div>
          {prazoExpirado && !substituicaoEmAndamento && (
            <p className="text-[11px] text-muted-foreground text-center">
              Faltam menos de {myMembro.prazo_recusa_horas ?? 48}h: não é mais possível recusar. Se não puder ir, indique quem vai no seu lugar; a coordenação aprova a troca.
            </p>
          )}
        </div>
      )}

      {myMembro && isPendente && recusando && confirmacaoAtiva && (
        <div className="border-t border-border/40 px-4 py-3 space-y-2">
          <p className="text-xs text-muted-foreground">Informe o motivo da recusa. <span className="text-destructive">Obrigatório.</span></p>
          <textarea
            className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring resize-none"
            placeholder="Ex: compromisso de trabalho, viagem em família…"
            rows={2}
            value={justificativa}
            onChange={(e) => setJustificativa(e.target.value)}
            autoFocus
          />
          {justificativa.trim().length > 0 && justificativa.trim().length < 10 && (
            <p className="text-[11px] text-destructive">Digite ao menos 10 caracteres.</p>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1 text-destructive border-destructive/30 hover:bg-destructive/10 rounded-xl"
              disabled={saving || justificativa.trim().length < 10}
              onClick={() => { onResponder(myMembro.id, "recusado", justificativa.trim()); setRecusando(false); }}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Confirmar recusa
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setRecusando(false); setJustificativa(""); }}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {myMembro && substituicaoEmAndamento && (
        <div className="border-t border-border/40 px-4 py-2 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/5">
          {substituicaoEmAndamento === "com_voluntario" && myMembro.substituto_indicado_nome
            ? `Troca pedida: ${myMembro.substituto_indicado_nome} no seu lugar. Aguardando aprovação da coordenação; até lá você continua escalado.`
            : "Pedido de substituição em aberto. Aguardando a coordenação."}
        </div>
      )}

      {myMembro && isRecusado && myMembro.recusado_em && (
        <div className="border-t border-border/40 px-4 py-2 text-[11px] text-muted-foreground">
          Recusado em {format(new Date(myMembro.recusado_em), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
        </div>
      )}

      {myMembro && (isConfirmado || isRecusado) && confirmacaoAtiva && (
        <div className="border-t border-border/40 px-4 py-2.5 space-y-1">
          {!prazoExpirado ? (
            <Button
              size="sm"
              variant="ghost"
              className="w-full text-muted-foreground text-xs h-8 rounded-xl"
              disabled={saving}
              onClick={() => onResponder(myMembro.id, "pendente")}
            >
              {isConfirmado ? "Cancelar confirmação" : "Mudar resposta"}
            </Button>
          ) : isConfirmado && podeIndicar ? (
            <Button
              size="sm"
              variant="ghost"
              className="w-full text-muted-foreground text-xs h-8 rounded-xl"
              onClick={() => onIndicarSubstituto(myMembro.id, myMembro.ministerio_nome)}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Não vou poder ir: indicar substituto
            </Button>
          ) : !substituicaoEmAndamento ? (
            <p className="text-[11px] text-muted-foreground text-center py-1">
              Prazo encerrado — fale com a coordenação para alterações.
            </p>
          ) : null}
        </div>
      )}

      {/* ── Lista de membros — colapsável, grid estilo admin ── */}
      {!showPresenca && escala.membrosEscalados.length > 0 && (
        <div className="border-t border-border/40">
          <button
            type="button"
            onClick={() => setShowMembros((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/30 transition"
          >
            <span className="font-medium">
              {showMembros ? "Ocultar escalados" : `Ver escalados (${escala.membrosEscalados.length})`}
            </span>
            {showMembros
              ? <ChevronUp className="h-3.5 w-3.5 shrink-0" />
              : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
          </button>
          {showMembros && (
            <div className="bg-muted/20 px-4 pb-4 pt-2 space-y-3">
              {grouped.map(({ categoria, ministerios }) => (
                <div key={categoria ?? "__sem__"}>
                  {categoria && (
                    <div className="flex items-center gap-2 mb-2">
                      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground shrink-0">{categoria}</p>
                      <div className="flex-1 h-px bg-border/50" />
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    {ministerios.map(({ ministerio_nome, ministerio_cor, membros: ms }) => {
                      const STATUS_DOT: Record<string, string> = {
                        confirmado: "#22c55e", presente: "#22c55e",
                        pendente: "#f59e0b",
                        recusado: "#ef4444", faltou: "#ef4444", ausente: "#ef4444",
                      };
                      return (
                        <div
                          key={ministerio_nome}
                          className="rounded-xl border border-border bg-background px-2.5 py-2"
                          style={{ borderLeftColor: ministerio_cor, borderLeftWidth: "3px" }}
                        >
                          <p className="text-[11px] font-semibold truncate mb-1.5" style={{ color: ministerio_cor }}>
                            {ministerio_nome}
                          </p>
                          <div className="flex flex-wrap gap-1">
                            {ms.map((m) => {
                              const isMe = m.membro_id === membroId;
                              return (
                                <span
                                  key={m.id}
                                  className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                    isMe
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "bg-muted/60 text-foreground/70"
                                  }`}
                                >
                                  {/* Dot de status: visível apenas para o próprio membro */}
                                  {isMe && (
                                    <span
                                      className="h-1.5 w-1.5 rounded-full shrink-0"
                                      style={{ backgroundColor: STATUS_DOT[m.status] ?? "#9ca3af" }}
                                    />
                                  )}
                                  {isMe ? "Você" : nomeExibicao(m.nome)}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Painel de presença (Admin escalado) ── */}
      {showPresenca && isAdministrador && isAssigned && (
        <div className="border-t border-border/40 bg-blue-500/5 dark:bg-blue-950/20">
          <div className="px-4 py-2.5 flex items-center gap-2 border-b border-blue-200/40 dark:border-blue-800/40">
            <Shield className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <p className="text-xs font-semibold text-blue-700 dark:text-blue-300">
              Sacristia
            </p>
          </div>

          {escala.membrosEscalados.map((m) => (
            <div key={m.id} className="px-4 py-3 border-t border-border/40 first:border-t-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">
                    {nomeExibicao(m.nome)}
                    {m.membro_id === membroId && (
                      <span className="ml-1.5 text-[10px] text-muted-foreground">(você)</span>
                    )}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: m.ministerio_cor }} />
                    {m.ministerio_nome}
                  </p>
                </div>
                <StatusBadge status={m.status} />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PRESENCE_STATUSES.map(({ value, label, active, idle }) => (
                  <button
                    key={value}
                    disabled={savingStatus}
                    onClick={() => onUpdateMemberStatus(
                      m.id,
                      isActivePresence(value, m.status) ? "pendente" : value,
                    )}
                    className={`text-xs px-2 py-2.5 rounded-xl font-semibold border transition min-h-[44px] ${
                      isActivePresence(value, m.status) ? active : idle
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}

          {escala.observacoes && (
            <div className="px-4 py-2.5 border-t border-border/40">
              <p className="text-xs text-muted-foreground italic">{escala.observacoes}</p>
            </div>
          )}
        </div>
      )}

      {/* Observações (sem painel de presença aberto) */}
      {escala.observacoes && !showPresenca && (
        <div className="border-t border-border/40 px-4 py-2.5">
          <p className="text-xs text-muted-foreground italic">{escala.observacoes}</p>
        </div>
      )}

      {/* Adicionar ao calendário — só para membros escalados */}
      {isAssigned && (
        <div className="border-t border-border/40 px-4 py-2.5 flex items-center gap-2">
          <CalendarPlus className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="text-[11px] text-muted-foreground mr-1">Calendário:</span>
          <button
            type="button"
            onClick={() => baixarICS(escala, myMembro?.ministerio_nome ?? "")}
            className="text-[11px] font-medium text-primary hover:underline"
          >
            iOS / iCal
          </button>
          <span className="text-muted-foreground/40">·</span>
          <a
            href={googleCalendarUrl(escala, myMembro?.ministerio_nome ?? "")}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] font-medium text-primary hover:underline"
          >
            Google Agenda
          </a>
        </div>
      )}
    </div>
  );
}

// ── CoordinatorTab ────────────────────────────────────────────────────

type CoordinatorTabProps = {
  coordEscalas: CoordEscala[];
  loading: boolean;
  membroId: string;
  isSecretario: boolean;
  savingPresencas: boolean;
  savingOcorrencia: boolean;
  onSavePresencas: (escala_id: string, updates: { id: string; status: string }[]) => void;
  onAddOcorrencia: (escala_id: string, tipo: string, descricao: string) => void;
};

function CoordinatorTab({
  coordEscalas, loading, membroId, isSecretario,
  savingPresencas, savingOcorrencia,
  onSavePresencas, onAddOcorrencia,
}: CoordinatorTabProps) {
  const hojeStr = new Date().toISOString().slice(0, 10);

  // Separa missas passadas com presença pendente das próximas
  const pendentes = coordEscalas.filter(
    (e) => e.data < hojeStr && e.membros.some((m) => m.status === "pendente"),
  );
  const proximas = coordEscalas.filter((e) => e.data >= hojeStr);
  const concluidas = coordEscalas.filter(
    (e) => e.data < hojeStr && e.membros.every((m) => m.status !== "pendente"),
  );

  if (loading) {
    return (
      <div className="space-y-2.5">
        {[1,2,3].map(i => <div key={i} className="h-28 rounded-2xl bg-muted/50 animate-pulse" />)}
      </div>
    );
  }

  if (coordEscalas.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-state-icon"><Shield className="h-5 w-5" /></div>
        <p className="empty-state-title">Nenhuma escala encontrada</p>
        <p className="empty-state-desc">
          {isSecretario
            ? "Você não está escalado em nenhuma missa dos últimos 90 dias."
            : "Nenhuma escala publicada nos últimos 90 dias."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* ── Missas passadas com presença pendente ── */}
      {pendentes.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 px-1">
            <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
              Presença pendente ({pendentes.length})
            </p>
          </div>
          {pendentes.map((escala) => (
            <EscalaCoordCard
              key={escala.escala_id}
              escala={escala}
              membroId={membroId}
              saving={savingPresencas}
              savingOcorrencia={savingOcorrencia}
              onSavePresencas={onSavePresencas}
              onAddOcorrencia={onAddOcorrencia}
            />
          ))}
        </div>
      )}

      {/* ── Escalas próximas ── */}
      {proximas.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 px-1">
            <span className="h-2 w-2 rounded-full bg-primary shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Próximas escalas
            </p>
          </div>
          {proximas.map((escala) => (
            <EscalaCoordCard
              key={escala.escala_id}
              escala={escala}
              membroId={membroId}
              saving={savingPresencas}
              savingOcorrencia={savingOcorrencia}
              onSavePresencas={onSavePresencas}
              onAddOcorrencia={onAddOcorrencia}
            />
          ))}
        </div>
      )}

      {/* ── Histórico concluído ── */}
      {concluidas.length > 0 && (
        <details className="group">
          <summary className="flex items-center gap-2 px-1 cursor-pointer list-none">
            <span className="h-2 w-2 rounded-full bg-green-500 shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Concluídas ({concluidas.length})
            </p>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground ml-auto group-open:rotate-180 transition-transform" />
          </summary>
          <div className="mt-3 space-y-3">
            {concluidas.map((escala) => (
              <EscalaCoordCard
                key={escala.escala_id}
                escala={escala}
                membroId={membroId}
                saving={savingPresencas}
                savingOcorrencia={savingOcorrencia}
                onSavePresencas={onSavePresencas}
                onAddOcorrencia={onAddOcorrencia}
              />
            ))}
          </div>
        </details>
      )}

      {pendentes.length === 0 && proximas.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon"><Shield className="h-5 w-5" /></div>
          <p className="empty-state-title">Tudo em dia</p>
          <p className="empty-state-desc">Nenhuma presença pendente e nenhuma escala próxima.</p>
        </div>
      )}
    </div>
  );
}

// ── EscalaCoordCard ───────────────────────────────────────────────────

type EscalaCoordCardProps = {
  escala: CoordEscala;
  membroId: string;
  saving: boolean;
  savingOcorrencia: boolean;
  onSavePresencas: (escala_id: string, updates: { id: string; status: string }[]) => void;
  onAddOcorrencia: (escala_id: string, tipo: string, descricao: string) => void;
};

function EscalaCoordCard({
  escala, membroId, saving, savingOcorrencia,
  onSavePresencas, onAddOcorrencia,
}: EscalaCoordCardProps) {
  const [showOcorrencia, setShowOcorrencia] = useState(false);
  const [ocorrenciaTipo, setOcorrenciaTipo] = useState("atraso");
  const [ocorrenciaDescricao, setOcorrenciaDescricao] = useState("");

  // Local state: guarda alterações antes de salvar
  const [pending, setPending] = useState<Record<string, string>>({});

  // Sincroniza quando o servidor retorna dados atualizados (após salvar)
  useEffect(() => {
    if (Object.keys(pending).length === 0) return;
    // Limpa pending apenas para membros cujo status no servidor já bateu
    setPending((prev) => {
      const next = { ...prev };
      for (const m of escala.membros) {
        if (next[m.escala_membro_id] === m.status) {
          delete next[m.escala_membro_id];
        }
      }
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [escala.membros]);

  const dateObj = new Date(escala.data + "T12:00:00");
  const isDirty = Object.keys(pending).length > 0;

  // Status efetivo = pending se houver, senão o do servidor
  function effectiveStatus(m: CoordMembro) {
    return pending[m.escala_membro_id] ?? m.status;
  }

  function toggleStatus(m: CoordMembro, s: string) {
    const current = effectiveStatus(m);
    const next = current === s ? "pendente" : s;
    setPending((prev) => ({ ...prev, [m.escala_membro_id]: next }));
  }

  function handleSave() {
    const updates = Object.entries(pending).map(([id, status]) => ({ id, status }));
    if (!updates.length) return;
    onSavePresencas(escala.escala_id, updates);
  }

  // Contadores baseados no status efetivo
  const membrosEfetivos = escala.membros.map((m) => ({ ...m, status: effectiveStatus(m) }));
  const presentes    = membrosEfetivos.filter((m) => m.status === "presente" || m.status === "confirmado").length;
  const faltaram     = membrosEfetivos.filter((m) => m.status === "faltou"   || m.status === "ausente").length;
  const atrasados    = membrosEfetivos.filter((m) => m.status === "atrasado").length;
  const justificaram = membrosEfetivos.filter((m) => m.status === "justificou" || m.status === "recusado").length;
  const pendentesN   = membrosEfetivos.filter((m) => m.status === "pendente").length;

  return (
    <div className="rounded-3xl border border-border bg-card shadow-altar overflow-hidden">
      {/* Header */}
      <div className="px-4 pt-4 pb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-base leading-snug">{escala.titulo}</p>
          <p className="text-xs text-muted-foreground capitalize mt-0.5">
            {format(dateObj, "EEEE, d 'de' MMMM", { locale: ptBR })}
            {escala.hora_inicio && ` · ${escala.hora_inicio.slice(0, 5)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 shrink-0 text-xs">
          {presentes    > 0 && <span className="px-2 py-0.5 rounded-full bg-green-500/15 text-green-700 dark:text-green-400 font-medium">{presentes} ✓</span>}
          {faltaram     > 0 && <span className="px-2 py-0.5 rounded-full bg-red-500/15 text-red-600 font-medium">{faltaram} ✗</span>}
          {atrasados    > 0 && <span className="px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-700 dark:text-orange-400 font-medium">{atrasados} ⏰</span>}
          {justificaram > 0 && <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400 font-medium">{justificaram} J</span>}
          {pendentesN   > 0 && <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground font-medium">{pendentesN} ?</span>}
        </div>
      </div>

      {/* Lista de membros */}
      <div className="border-t border-border">
        <div className="px-4 py-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Users className="h-3.5 w-3.5" />
          <span>{escala.membros.length} membro{escala.membros.length !== 1 ? "s" : ""} escalado{escala.membros.length !== 1 ? "s" : ""}</span>
        </div>
        {escala.membros.map((m) => {
          const status = effectiveStatus(m);
          const hasPending = m.escala_membro_id in pending;
          return (
            <div key={m.escala_membro_id} className={`px-4 py-3 border-t border-border/60 space-y-2 ${hasPending ? "bg-primary/3" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">
                    {m.nome}
                    {m.membro_id === membroId && (
                      <span className="ml-2 text-[10px] text-muted-foreground font-normal">(você)</span>
                    )}
                    {hasPending && (
                      <span className="ml-2 text-[10px] text-primary font-normal">· alterado</span>
                    )}
                  </p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <StatusBadge status={status} />
                    {/* Quem registrou */}
                    {m.registrado_por_nome && !hasPending && (
                      <span className="text-[10px] text-muted-foreground">
                        por {m.registrado_por_nome}
                        {m.registrado_em && (
                          <> · {format(new Date(m.registrado_em), "d/MM HH:mm")}</>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(["presente", "faltou", "justificou", "atrasado"] as const).map((s) => {
                  const isActive =
                    s === "presente"    ? status === "presente"   || status === "confirmado"
                    : s === "faltou"    ? status === "faltou"     || status === "ausente"
                    : s === "justificou"? status === "justificou" || status === "recusado"
                    : status === "atrasado";

                  const colors: Record<string, string> = {
                    presente:   isActive ? "bg-green-500 text-white" : "bg-green-500/10 text-green-700 dark:text-green-400 hover:bg-green-500/20",
                    faltou:     s === "faltou" && isActive ? "bg-red-500 text-white" : "bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20",
                    justificou: s === "justificou" && isActive ? "bg-amber-500 text-white" : "bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20",
                    atrasado:   s === "atrasado" && isActive ? "bg-orange-500 text-white" : "bg-orange-500/10 text-orange-700 dark:text-orange-400 hover:bg-orange-500/20",
                  };
                  const label: Record<string, string> = { presente: "Presente", faltou: "Faltou", justificou: "Justificou", atrasado: "Atrasado" };
                  return (
                    <button
                      key={s}
                      disabled={saving}
                      onClick={() => toggleStatus(m, s)}
                      className={`text-xs px-2 py-2.5 rounded-xl font-semibold transition min-h-[44px] ${colors[s]}`}
                    >
                      {label[s]}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Botão Salvar presenças */}
      <div className="border-t border-border px-4 py-3">
        <Button
          className="w-full gap-2"
          disabled={!isDirty || saving}
          onClick={handleSave}
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          {isDirty ? "Salvar presenças" : "Sem alterações"}
        </Button>
      </div>

      {/* Registrar ocorrência */}
      <div className="border-t border-border px-4 py-3">
        <button
          onClick={() => setShowOcorrencia((v) => !v)}
          className="w-full flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 transition rounded-lg px-2 py-2.5 -mx-2"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 text-left">Registrar ocorrência</span>
          {showOcorrencia ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showOcorrencia && (
          <div className="mt-3 space-y-2">
            <select
              value={ocorrenciaTipo}
              onChange={(e) => setOcorrenciaTipo(e.target.value)}
              className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring"
            >
              {TIPOS_OCORRENCIA.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <textarea
              value={ocorrenciaDescricao}
              onChange={(e) => setOcorrenciaDescricao(e.target.value)}
              placeholder="Descreva o que ocorreu…"
              rows={3}
              className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring resize-none"
            />
            <Button
              size="sm"
              disabled={savingOcorrencia || !ocorrenciaDescricao.trim()}
              onClick={() => {
                onAddOcorrencia(escala.escala_id, ocorrenciaTipo, ocorrenciaDescricao.trim());
                setOcorrenciaDescricao("");
                setShowOcorrencia(false);
              }}
              className="w-full"
            >
              {savingOcorrencia ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Registrar ocorrência
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── IndisponibilidadeTab ──────────────────────────────────────────────

function IndisponibilidadeTab({
  indisps, loading, diasAntecedencia, onAdd, onAddRange, onRemove, saving,
}: {
  indisps: IndispItem[];
  loading: boolean;
  diasAntecedencia: number;
  onAdd: (data: string, motivo: string, tipo: string, hora_inicio: string | null, hora_fim: string | null) => void;
  onAddRange: (datas: string[], motivo: string) => void;
  onRemove: (id: string) => void;
  saving: boolean;
}) {
  const [modo, setModo] = useState<"unica" | "multipla" | "periodo">("unica");
  const [newData, setNewData] = useState("");
  const [newMotivo, setNewMotivo] = useState("");
  const [newTipo, setNewTipo] = useState<"dia" | "horario">("dia");
  const [newHoraInicio, setNewHoraInicio] = useState("");
  const [newHoraFim, setNewHoraFim] = useState("");
  // Período (férias/atestado)
  const [rangeInicio, setRangeInicio] = useState("");
  const [rangeFim, setRangeFim] = useState("");
  const [rangeMotivo, setRangeMotivo] = useState("");
  // Datas avulsas (múltipla seleção aleatória)
  const [multiDatas, setMultiDatas] = useState<string[]>([]);
  const [multiMotivo, setMultiMotivo] = useState("");
  const [calViewDate, setCalViewDate] = useState<Date>(() => new Date());
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const minDate = diasAntecedencia > 0
    ? (() => { const d = new Date(); d.setDate(d.getDate() + diasAntecedencia); return d.toISOString().slice(0, 10); })()
    : new Date().toISOString().slice(0, 10);

  // Calcula datas no intervalo (inclusive)
  const datasNoRange = useMemo(() => {
    if (!rangeInicio || !rangeFim || rangeFim < rangeInicio) return [];
    const datas: string[] = [];
    const cur = new Date(rangeInicio + "T12:00:00");
    const fim = new Date(rangeFim + "T12:00:00");
    while (cur <= fim) {
      datas.push(cur.toISOString().slice(0, 10));
      cur.setDate(cur.getDate() + 1);
    }
    return datas;
  }, [rangeInicio, rangeFim]);

  const canAdd = !!newData && !!newMotivo.trim() && (newTipo === "dia" || !!newHoraInicio);
  const canAddRange = !!rangeInicio && !!rangeFim && rangeFim >= rangeInicio && !!rangeMotivo.trim() && datasNoRange.length > 0;
  const canAddMulti = multiDatas.length > 0 && !!multiMotivo.trim();

  function handleAdd() {
    if (!canAdd) return;
    if (indisps.some((i) => i.data === newData && i.tipo === "dia")) {
      toast.error("Essa data já está bloqueada.");
      return;
    }
    onAdd(
      newData,
      newMotivo.trim(),
      newTipo === "horario" ? "periodo" : "dia",
      newTipo === "horario" ? (newHoraInicio || null) : null,
      newTipo === "horario" ? (newHoraFim || null) : null,
    );
    setNewData(""); setNewMotivo(""); setNewHoraInicio(""); setNewHoraFim(""); setNewTipo("dia");
  }

  function handleAddRange() {
    if (!canAddRange) return;
    const datasNovos = datasNoRange.filter((d) => !indisps.some((i) => i.data === d));
    if (datasNovos.length === 0) {
      toast.error("Todas as datas desse período já estão bloqueadas.");
      return;
    }
    onAddRange(datasNovos, rangeMotivo.trim());
    setRangeInicio(""); setRangeFim(""); setRangeMotivo("");
  }

  function handleAddMulti() {
    if (!canAddMulti) return;
    const datasNovos = multiDatas.filter((d) => !indisps.some((i) => i.data === d));
    if (datasNovos.length === 0) {
      toast.error("Todas as datas selecionadas já estão bloqueadas.");
      return;
    }
    onAddRange(datasNovos.sort(), multiMotivo.trim());
    setMultiDatas([]); setMultiMotivo("");
  }

  function toggleMultiData(dateStr: string) {
    setMultiDatas((prev) =>
      prev.includes(dateStr) ? prev.filter((d) => d !== dateStr) : [...prev, dateStr]
    );
  }

  // Gera dias do mês para o calendário avulso
  const calDays = useMemo(() => {
    const year = calViewDate.getFullYear();
    const month = calViewDate.getMonth();
    const firstDay = new Date(year, month, 1).getDay(); // 0=Dom
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const days: (string | null)[] = Array(firstDay).fill(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      days.push(iso);
    }
    return days;
  }, [calViewDate]);

  // Agrupa por mês (key = "2026-06")
  const byMonth: Record<string, IndispItem[]> = {};
  for (const ind of indisps) {
    const key = ind.data.slice(0, 7);
    if (!byMonth[key]) byMonth[key] = [];
    byMonth[key].push(ind);
  }

  const deleteTarget = indisps.find((i) => i.id === deleteConfirmId);

  return (
    <div className="space-y-5">

      {/* Header */}
      <div>
        <p className="section-label mb-2">Escalas</p>
        <h2 className="page-header-title">Indisponibilidades</h2>
        <p className="page-header-sub">
          Registre as datas em que não poderá servir. O motor de escalas vai respeitá-las.
        </p>
      </div>

      {/* Regra de antecedência */}
      {diasAntecedencia > 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-4 py-3.5">
          <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">Regra de antecedência</p>
            <p className="text-xs text-amber-800 dark:text-amber-400 mt-0.5">
              Registre com pelo menos{" "}
              <strong>{diasAntecedencia} dia{diasAntecedencia !== 1 ? "s" : ""}</strong>{" "}
              de antecedência. Datas mais próximas estão bloqueadas pelo calendário.
            </p>
          </div>
        </div>
      )}

      {/* Formulário */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Nova indisponibilidade</p>

          {/* Seletor de modo */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-muted">
            {(["unica", "multipla", "periodo"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setModo(m)}
                className={`py-2 rounded-lg text-xs font-medium transition-all ${
                  modo === m
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {m === "unica" ? "📅 Data única" : m === "multipla" ? "📌 Avulsas" : "🗓️ Período"}
              </button>
            ))}
          </div>
        </div>

        {modo === "unica" ? (
          <>
            {/* Data + Tipo */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground/70">Data <span className="text-destructive">*</span></label>
                <input
                  type="date"
                  value={newData}
                  min={minDate}
                  onChange={(e) => setNewData(e.target.value)}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground/70">Tipo</label>
                <div className="flex gap-1.5">
                  {(["dia", "horario"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setNewTipo(t)}
                      className={`flex-1 py-2.5 rounded-xl border text-sm font-medium transition-colors ${
                        newTipo === t
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background text-muted-foreground border-input hover:border-ring"
                      }`}
                    >
                      {t === "dia" ? "Dia inteiro" : "Horário"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Horário (só para horario) */}
            {newTipo === "horario" && (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground/70">De <span className="text-destructive">*</span></label>
                  <input
                    type="time"
                    value={newHoraInicio}
                    onChange={(e) => setNewHoraInicio(e.target.value)}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground/70">Até <span className="text-muted-foreground/40">(opcional)</span></label>
                  <input
                    type="time"
                    value={newHoraFim}
                    onChange={(e) => setNewHoraFim(e.target.value)}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                  />
                </div>
              </div>
            )}

            {/* Motivo + Botão */}
            <div className="flex gap-2 items-end">
              <div className="flex-1 space-y-1">
                <label className="text-xs text-muted-foreground/70">
                  Motivo <span className="text-destructive">*</span>
                </label>
                <input
                  placeholder="Ex: viagem, compromisso familiar, trabalho…"
                  value={newMotivo}
                  onChange={(e) => setNewMotivo(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAdd()}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
              <Button
                size="sm"
                disabled={!canAdd || saving}
                onClick={handleAdd}
                className="h-[42px] px-4 shrink-0"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span className="ml-1">Registrar</span>
              </Button>
            </div>
          </>
        ) : modo === "multipla" ? (
          <>
            {/* Modo datas avulsas: calendário de clique múltiplo */}
            <div className="space-y-3">
              {/* Navegação de mês */}
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setCalViewDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))}
                  className="p-1.5 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                >
                  ‹
                </button>
                <span className="text-sm font-semibold capitalize">
                  {format(calViewDate, "MMMM 'de' yyyy", { locale: ptBR })}
                </span>
                <button
                  type="button"
                  onClick={() => setCalViewDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))}
                  className="p-1.5 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                >
                  ›
                </button>
              </div>

              {/* Header dias da semana */}
              <div className="grid grid-cols-7 text-center">
                {["D","S","T","Q","Q","S","S"].map((d, i) => (
                  <span key={i} className="text-[10px] font-bold text-muted-foreground/50 pb-1">{d}</span>
                ))}
              </div>

              {/* Grade de dias */}
              <div className="grid grid-cols-7 gap-0.5">
                {calDays.map((dateStr, idx) => {
                  if (!dateStr) return <span key={idx} />;
                  const isBefore = dateStr < minDate;
                  const alreadyBlocked = indisps.some((i) => i.data === dateStr);
                  const isSelected = multiDatas.includes(dateStr);
                  const disabled = isBefore || alreadyBlocked;
                  return (
                    <button
                      key={dateStr}
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleMultiData(dateStr)}
                      title={alreadyBlocked ? "Já bloqueada" : isBefore ? "Antecedência mínima" : dateStr}
                      className={`aspect-square w-full text-xs rounded-lg font-medium transition-colors ${
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : alreadyBlocked
                          ? "bg-muted/40 text-muted-foreground/30 line-through cursor-not-allowed"
                          : isBefore
                          ? "text-muted-foreground/30 cursor-not-allowed"
                          : "hover:bg-primary/15 hover:text-primary text-foreground"
                      }`}
                    >
                      {parseInt(dateStr.slice(8), 10)}
                    </button>
                  );
                })}
              </div>

              {/* Resumo da seleção */}
              {multiDatas.length > 0 && (
                <div className="flex items-center gap-2 rounded-xl bg-primary/5 border border-primary/20 px-3.5 py-2.5">
                  <CalendarOff className="h-4 w-4 text-primary shrink-0" />
                  <p className="text-sm text-primary font-medium">
                    {multiDatas.length} dia{multiDatas.length !== 1 ? "s" : ""} selecionado{multiDatas.length !== 1 ? "s" : ""}
                    <button
                      type="button"
                      onClick={() => setMultiDatas([])}
                      className="ml-2 text-xs text-primary/50 hover:text-primary underline"
                    >
                      limpar
                    </button>
                  </p>
                </div>
              )}
            </div>

            {/* Motivo + Botão */}
            <div className="flex gap-2 items-end">
              <div className="flex-1 space-y-1">
                <label className="text-xs text-muted-foreground/70">
                  Motivo <span className="text-destructive">*</span>
                </label>
                <input
                  placeholder="Ex: compromissos pessoais, trabalho…"
                  value={multiMotivo}
                  onChange={(e) => setMultiMotivo(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddMulti()}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
              <Button
                size="sm"
                disabled={!canAddMulti || saving}
                onClick={handleAddMulti}
                className="h-[42px] px-4 shrink-0"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span className="ml-1">Bloquear</span>
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Modo período: início + fim */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground/70">De <span className="text-destructive">*</span></label>
                <input
                  type="date"
                  value={rangeInicio}
                  min={minDate}
                  onChange={(e) => { setRangeInicio(e.target.value); if (e.target.value > rangeFim) setRangeFim(""); }}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground/70">Até <span className="text-destructive">*</span></label>
                <input
                  type="date"
                  value={rangeFim}
                  min={rangeInicio || minDate}
                  onChange={(e) => setRangeFim(e.target.value)}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
            </div>

            {/* Preview do range */}
            {datasNoRange.length > 0 && (
              <div className="flex items-center gap-2 rounded-xl bg-primary/5 border border-primary/20 px-3.5 py-2.5">
                <CalendarOff className="h-4 w-4 text-primary shrink-0" />
                <p className="text-sm text-primary font-medium">
                  {datasNoRange.length} dia{datasNoRange.length !== 1 ? "s" : ""} bloqueado{datasNoRange.length !== 1 ? "s" : ""}
                  {datasNoRange.length <= 14 && (
                    <span className="text-xs text-primary/60 ml-1.5 font-normal">
                      ({format(new Date(rangeInicio + "T12:00:00"), "d/MM", { locale: ptBR })} → {format(new Date(rangeFim + "T12:00:00"), "d/MM/yy", { locale: ptBR })})
                    </span>
                  )}
                </p>
              </div>
            )}

            {/* Motivo + Botão */}
            <div className="flex gap-2 items-end">
              <div className="flex-1 space-y-1">
                <label className="text-xs text-muted-foreground/70">
                  Motivo <span className="text-destructive">*</span>
                </label>
                <input
                  placeholder="Ex: férias, atestado médico, viagem…"
                  value={rangeMotivo}
                  onChange={(e) => setRangeMotivo(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddRange()}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm outline-none focus:border-ring"
                />
              </div>
              <Button
                size="sm"
                disabled={!canAddRange || saving}
                onClick={handleAddRange}
                className="h-[42px] px-4 shrink-0"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span className="ml-1">Bloquear</span>
              </Button>
            </div>
          </>
        )}
      </div>

      {/* Lista */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <CalendarOff className="h-3.5 w-3.5 text-muted-foreground" />
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/60">
            Registradas{indisps.length > 0 ? ` (${indisps.length})` : ""}
          </p>
        </div>

        {loading ? (
          <div className="space-y-2">
            {[1,2].map(i => <div key={i} className="h-16 rounded-2xl bg-muted/50 animate-pulse" />)}
          </div>
        ) : indisps.length === 0 ? (
          <div className="empty-state py-8">
            <div className="empty-state-icon"><CalendarOff className="h-5 w-5" /></div>
            <p className="empty-state-title">Nenhuma data bloqueada</p>
            <p className="empty-state-desc">
              Use o formulário acima para registrar suas indisponibilidades.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {Object.entries(byMonth).map(([monthKey, items]) => {
              const monthDate = new Date(monthKey + "-01T12:00:00");
              const monthLabel = format(monthDate, "MMMM 'de' yyyy", { locale: ptBR });
              return (
                <div key={monthKey}>
                  {/* Separador de mês */}
                  <div className="flex items-center gap-2 mb-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground shrink-0 capitalize">
                      {monthLabel}
                    </p>
                    <div className="flex-1 h-px bg-border/50" />
                    <span className="text-[10px] text-muted-foreground/50 shrink-0">{items.length}</span>
                  </div>
                  <div className="space-y-2">
                    {items.map((ind) => {
                      const dateObj = new Date(ind.data + "T12:00:00");
                      const isToday = ind.data === new Date().toISOString().slice(0, 10);
                      return (
                        <div
                          key={ind.id}
                          className={`flex items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3 ${
                            isToday
                              ? "border-amber-200 bg-amber-50/40 dark:bg-amber-950/10 dark:border-amber-800"
                              : "border-border"
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium capitalize leading-snug">
                              {format(dateObj, "EEEE, d 'de' MMMM 'de' yyyy", { locale: ptBR })}
                            </p>
                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                              {ind.tipo === "periodo" && ind.hora_inicio ? (
                                <span className="text-[10px] font-semibold text-amber-700 bg-amber-100 dark:bg-amber-900/30 px-1.5 py-0.5 rounded-md">
                                  {ind.hora_inicio.slice(0, 5)}{ind.hora_fim ? ` – ${ind.hora_fim.slice(0, 5)}` : ""}
                                </span>
                              ) : (
                                <span className="text-[10px] text-muted-foreground/50">Dia inteiro</span>
                              )}
                              {ind.motivo && (
                                <span className="text-xs text-muted-foreground truncate">{ind.motivo}</span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(ind.id)}
                            className="shrink-0 p-2 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition"
                            title="Remover data"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Confirmação de exclusão */}
      <AlertDialog open={!!deleteConfirmId} onOpenChange={(o) => !o && setDeleteConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover indisponibilidade?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? `${format(new Date(deleteTarget.data + "T12:00:00"), "EEEE, d 'de' MMMM 'de' yyyy", { locale: ptBR })} será liberada para escalas novamente.`
                : "Esta ação não pode ser desfeita."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deleteConfirmId) {
                  onRemove(deleteConfirmId);
                  setDeleteConfirmId(null);
                }
              }}
            >
              Remover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ── HistoricoTab ──────────────────────────────────────────────────────

function HistoricoTab({ historico, loading }: { historico: HistoricoItem[]; loading: boolean }) {
  const totalPontos = historico.reduce((s, h) => s + (h.pontos ?? 0), 0);
  // 'confirmado' = membro sinalizou que vai, mas secretário ainda não registrou presença real
  const servidas = historico.filter((h) => h.status === "presente" || h.status === "atrasado").length;

  if (loading) {
    return (
      <div className="p-4 pb-24">
        <PageSkeleton cards={4} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {historico.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-border bg-card px-4 py-3 text-center">
            <p className="text-2xl font-serif">{servidas}</p>
            <p className="text-xs text-muted-foreground mt-0.5">missas servidas</p>
          </div>
          <div className="rounded-xl border border-border bg-card px-4 py-3 text-center">
            <p className="text-2xl font-serif">{totalPontos}</p>
            <p className="text-xs text-muted-foreground mt-0.5">pontos acumulados</p>
          </div>
        </div>
      )}
      {historico.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center">
          <History className="h-7 w-7 mx-auto text-muted-foreground mb-2" />
          <p className="text-sm text-muted-foreground">Nenhuma participação registrada ainda.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {historico.map((h) => (
            <div key={h.escala_membro_id} className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
              <div className="shrink-0">
                {h.status === "presente" ? (
                  <CheckCircle2 className="h-4 w-4 text-green-500" />
                ) : h.status === "atrasado" ? (
                  <CheckCircle2 className="h-4 w-4 text-orange-400" />
                ) : h.status === "confirmado" ? (
                  <Clock className="h-4 w-4 text-blue-400" />
                ) : (h.status === "faltou" || h.status === "ausente") ? (
                  <XCircle className="h-4 w-4 text-red-400" />
                ) : h.status === "justificou" ? (
                  <XCircle className="h-4 w-4 text-amber-400" />
                ) : (
                  <XCircle className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{h.titulo}</p>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: h.ministerio_cor }} />
                  <p className="text-xs text-muted-foreground">
                    {format(new Date(h.data + "T12:00:00"), "d MMM yyyy", { locale: ptBR })} · {h.ministerio_nome}
                    {h.status === "confirmado" && (
                      <span className="ml-1 text-blue-500">· aguardando secretário</span>
                    )}
                  </p>
                </div>
              </div>
              {h.pontos != null && h.pontos !== 0 && h.status !== "confirmado" && (
                <span className={`text-xs font-medium shrink-0 ${h.pontos > 0 ? "text-muted-foreground" : "text-red-400"}`}>
                  {h.pontos > 0 ? "+" : ""}{h.pontos}pts
                </span>
              )}
            </div>
          ))}

        </div>
      )}
    </div>
  );
}
