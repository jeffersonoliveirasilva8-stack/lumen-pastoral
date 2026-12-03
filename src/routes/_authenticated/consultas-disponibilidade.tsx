import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { format } from "date-fns";
import { Loader2, Plus, ClipboardList } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  ConsultaForm,
  type ConsultaEdicao,
} from "@/components/consultas/ConsultaForm";
import { ConsultaPainel } from "@/components/consultas/ConsultaPainel";
import {
  ROTULO_STATUS,
  dataCurta,
  statusExibicao,
  type StatusConsulta,
} from "@/lib/consulta-disponibilidade";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute(
  "/_authenticated/consultas-disponibilidade",
)({
  component: ConsultasDisponibilidadePage,
  head: () => ({
    meta: [{ title: "Consultas de disponibilidade — Lumen Pastoral" }],
  }),
});

// Mesmos perfis que gerenciam Comunicados.
const PERFIS_AUTORIZADOS = ["coordenador", "admin_paroquial", "super_admin"];

type ItemLista = {
  id: string;
  titulo: string;
  status: StatusConsulta;
  prazo_resposta: string;
  hora_inicio: string;
  recorrente?: boolean;
  primeira_data: string | null;
  ultima_data: string | null;
  total_destinatarios: number;
  total_responderam: number;
};

const COR_STATUS: Record<string, string> = {
  rascunho: "bg-muted text-muted-foreground border-border",
  aberta: "bg-emerald-100 text-emerald-800 border-emerald-200",
  prazo_encerrado: "bg-amber-100 text-amber-800 border-amber-200",
  encerrada: "bg-slate-200 text-slate-700 border-slate-300",
};

function ConsultasDisponibilidadePage() {
  const { profile, roles } = useAuth();
  const paroquiaId = profile?.paroquia_id ?? undefined;
  const temPermissao = roles.some((r) => PERFIS_AUTORIZADOS.includes(r));
  const [selecionada, setSelecionada] = useState<string | null>(null);
  const [formAberto, setFormAberto] = useState(false);
  const [emEdicao, setEmEdicao] = useState<ConsultaEdicao | null>(null);

  const { data: lista = [], isLoading } = useQuery<ItemLista[]>({
    queryKey: ["cons-lista", paroquiaId],
    enabled: !!paroquiaId && temPermissao,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("coord_listar_consultas", {
        p_paroquia_id: paroquiaId,
      });
      if (error) throw error;
      return data ?? [];
    },
  });

  if (!temPermissao) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <p className="text-sm text-muted-foreground">
          Somente a coordenação pode gerenciar consultas de disponibilidade.
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-10 max-w-5xl mx-auto pb-28 space-y-5">
      <div className="page-header mt-4">
        <div>
          <h1 className="page-header-title">Consultas de disponibilidade</h1>
          <p className="page-header-sub">
            Pergunte aos membros quem consegue servir numa celebração
            específica, antes de montar a escala. As respostas não alteram
            escalas nem disponibilidades permanentes.
          </p>
        </div>
        <Button
          className="rounded-xl"
          onClick={() => {
            setEmEdicao(null);
            setFormAberto(true);
          }}
        >
          <Plus className="h-4 w-4 mr-1" /> Nova consulta
        </Button>
      </div>

      {selecionada && paroquiaId ? (
        <ConsultaPainel
          key={selecionada}
          consultaId={selecionada}
          paroquiaId={paroquiaId}
          onVoltar={() => setSelecionada(null)}
          onEditar={(c) => {
            setEmEdicao(c);
            setFormAberto(true);
          }}
        />
      ) : isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : lista.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground space-y-2">
          <ClipboardList className="h-8 w-8 mx-auto opacity-50" />
          <p>
            Nenhuma consulta ainda. Crie uma quando surgir uma celebração em
            horário novo ou uma necessidade específica.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {lista.map((c) => {
            const st = statusExibicao(c);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelecionada(c.id)}
                className="w-full text-left rounded-2xl border border-border bg-card p-4 hover:shadow-md transition-shadow"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium">{c.titulo}</span>
                  <span
                    className={`text-xs rounded-full border px-2 py-0.5 ${COR_STATUS[st]}`}
                  >
                    {ROTULO_STATUS[st]}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {c.recorrente
                    ? "toda semana, sem data final"
                    : c.primeira_data
                      ? c.primeira_data === c.ultima_data
                        ? dataCurta(c.primeira_data)
                        : `${dataCurta(c.primeira_data)} a ${dataCurta(c.ultima_data!)}`
                      : "sem datas"}
                  {" · "}
                  {c.hora_inicio.slice(0, 5)}
                  {" · prazo "}
                  {format(new Date(c.prazo_resposta), "dd/MM HH:mm")}
                  {c.status !== "rascunho" &&
                    ` · ${c.total_responderam}/${c.total_destinatarios} responderam`}
                </p>
              </button>
            );
          })}
        </div>
      )}

      {paroquiaId && (
        <ConsultaForm
          open={formAberto}
          onClose={() => setFormAberto(false)}
          paroquiaId={paroquiaId}
          consulta={emEdicao}
          onSaved={(id) => {
            setFormAberto(false);
            setSelecionada(id);
          }}
        />
      )}
    </div>
  );
}
