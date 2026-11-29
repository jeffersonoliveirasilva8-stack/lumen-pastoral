import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, ChevronRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

type Resumo = {
  id: string;
  pode_responder: boolean;
  respondido_em: string | null;
};

/**
 * Aviso na Home só quando há consulta de disponibilidade aberta, enviada ao
 * membro e ainda sem resposta. Nada obrigatório: não bloqueia nenhuma tela.
 */
export function ConsultaDisponibilidadeCTA({ membroId }: { membroId: string }) {
  const { data } = useQuery<Resumo[]>({
    queryKey: ["pm-consultas", membroId],
    staleTime: 2 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("membro_listar_consultas");
      if (error) return []; // migration ainda não aplicada → não mostra nada
      return data ?? [];
    },
  });

  const pendentes = (data ?? []).filter(
    (c) => c.pode_responder && !c.respondido_em,
  );
  if (pendentes.length === 0) return null;

  return (
    <Link
      to="/portal-membro/disponibilidade"
      className="flex items-center gap-4 rounded-2xl border border-amber-300 bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-950/40 dark:to-yellow-950/20 p-4 shadow-sm hover:shadow-md transition-shadow"
    >
      <div className="h-11 w-11 rounded-xl bg-amber-500/15 text-amber-600 flex items-center justify-center shrink-0">
        <ClipboardList className="h-6 w-6" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-medium text-sm">
          {pendentes.length === 1
            ? "A coordenação quer saber se você consegue servir"
            : `${pendentes.length} consultas de disponibilidade esperam sua resposta`}
        </p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Leva menos de um minuto.
        </p>
      </div>
      <ChevronRight className="h-5 w-5 text-muted-foreground shrink-0" />
    </Link>
  );
}
