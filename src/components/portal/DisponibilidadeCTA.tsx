import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Sun, ChevronRight } from "lucide-react";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import {
  disponibilidadeExpirada,
  type VigenciaDisponibilidade,
} from "@/lib/disponibilidade-missa";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

type FormData = {
  missas: { id: string; hora_inicio: string | null }[];
  respostas: { vigencia: VigenciaDisponibilidade; data_fim: string | null }[];
};

/**
 * Convite na Home do portal para preencher a disponibilidade das missas
 * opt-in (ex.: 6h). Aparece só quando há missa pedindo disponibilidade e o
 * membro ainda não respondeu, ou quando todas as respostas de férias venceram.
 */
export function DisponibilidadeCTA({ membroId }: { membroId: string }) {
  const { data } = useQuery<FormData | null>({
    queryKey: ["pm-disponibilidade-missa", membroId],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc(
        "membro_get_form_disponibilidade",
      );
      if (error) return null; // migration ainda não aplicada → não mostra nada
      return data as FormData;
    },
  });

  if (!data || data.missas.length === 0) return null;
  const hoje = format(new Date(), "yyyy-MM-dd");
  const semResposta = data.respostas.length === 0;
  const tudoVencido =
    !semResposta &&
    data.respostas.every((r) => disponibilidadeExpirada(r, hoje));
  if (!semResposta && !tudoVencido) return null;

  const horas = [
    ...new Set(
      data.missas.map((m) => m.hora_inicio?.slice(0, 2)).filter(Boolean),
    ),
  ]
    .map((h) => `${Number(h)}h`)
    .join(" e ");

  return (
    <Link
      to="/portal-membro/disponibilidade"
      className="flex items-center gap-4 rounded-2xl border border-amber-300 bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-950/40 dark:to-yellow-950/20 p-4 shadow-sm hover:shadow-md transition-shadow"
    >
      <div className="h-11 w-11 rounded-xl bg-amber-500/15 text-amber-600 flex items-center justify-center shrink-0">
        <Sun className="h-6 w-6" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-medium text-sm">
          {tudoVencido
            ? "Suas férias acabaram. Ainda consegue servir?"
            : `Nova missa das ${horas}: você consegue servir?`}
        </p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Marque os dias da semana em que pode servir. Leva menos de um minuto.
        </p>
      </div>
      <ChevronRight className="h-5 w-5 text-muted-foreground shrink-0" />
    </Link>
  );
}
