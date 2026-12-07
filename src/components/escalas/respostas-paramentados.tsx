// Respostas da convocação "Todos paramentados" (migration 260): quem confirmou,
// quem recusou (com a justificativa) e quem ainda não respondeu.

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

type Linha = {
  membro_id: string;
  nome: string;
  presente: boolean | null;
  confirmado: boolean;
  justificativa: string | null;
};

export function RespostasParamentados({ escalaId }: { escalaId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["respostas-paramentados", escalaId],
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const { data: ev } = await db
        .from("formacoes_eventos")
        .select("id")
        .eq("escala_id", escalaId)
        .maybeSingle();
      if (!ev?.id) return null;
      const { data: rows, error } = await db
        .from("presencas_eventos")
        .select(
          "membro_id, presente, confirmado_pelo_membro, justificativa, membros!inner(nome, ativo)",
        )
        .eq("evento_id", ev.id)
        .eq("membros.ativo", true);
      if (error) throw error;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return ((rows ?? []) as any[])
        .map((r): Linha => ({
          membro_id: r.membro_id,
          nome: r.membros?.nome ?? "Membro",
          presente: r.presente,
          confirmado: r.confirmado_pelo_membro === true,
          justificativa: r.justificativa,
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome));
    },
  });

  if (isLoading)
    return (
      <p className="text-xs text-muted-foreground">
        Carregando respostas da pastoral…
      </p>
    );
  if (!data) {
    return (
      <div className="rounded-xl border border-dashed px-4 py-3 text-xs text-muted-foreground">
        👘 Todos paramentados: a pastoral será avisada quando a escala for
        publicada.
      </div>
    );
  }
  const recusas = data.filter((l) => l.presente === false);
  const confirmados = data.filter(
    (l) => l.presente !== false && (l.confirmado || l.presente === true),
  );
  const pendentes = data.filter((l) => l.presente === null && !l.confirmado);

  return (
    <div className="rounded-xl border px-4 py-3 space-y-2 text-xs">
      <p className="text-sm font-semibold">
        👘 Todos paramentados: respostas da pastoral
      </p>
      <div className="flex flex-wrap gap-3">
        <span className="text-emerald-700 dark:text-emerald-400 font-medium">
          {confirmados.length} confirmaram
        </span>
        <span className="text-red-700 dark:text-red-400 font-medium">
          {recusas.length} recusaram
        </span>
        <span className="text-muted-foreground">
          {pendentes.length} sem resposta
        </span>
      </div>
      {recusas.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">Recusas e justificativas</p>
          {recusas.map((l) => (
            <p key={l.membro_id}>
              <strong>{l.nome}:</strong>{" "}
              {l.justificativa?.trim() || (
                <em className="text-muted-foreground">sem justificativa</em>
              )}
            </p>
          ))}
        </div>
      )}
      {pendentes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            Ver quem ainda não respondeu
          </summary>
          <p className="mt-1 text-muted-foreground leading-relaxed">
            {pendentes.map((l) => l.nome).join(", ")}
          </p>
        </details>
      )}
    </div>
  );
}
