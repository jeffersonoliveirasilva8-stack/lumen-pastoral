// Presença de quem foi paramentado sem função numa Missa Solene (migration 262).
// A coordenação marca quem compareceu paramentado; cada um recebe a mesma
// pontuação de presença em solene de quem serviu com função. Funciona também
// para solenes que já passaram (escalas arquivadas).

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, Loader2, Search, Shirt, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { supabaseErrorMessage } from "@/lib/supabase-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

type MembroBasico = { id: string; nome: string };

const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function PresencaParamentados({
  escalaId,
  membros,
  comFuncao,
}: {
  escalaId: string;
  membros: MembroBasico[];
  /** membro_ids com função ativa nesta escala (registram presença no bloco de presenças) */
  comFuncao: string[];
}) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState("");
  const [marcados, setMarcados] = useState<Set<string>>(new Set());

  const { data, isLoading } = useQuery({
    queryKey: ["paramentados-solene", escalaId],
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const { data: conv, error } = await db
        .from("escala_convocacoes")
        .select("membro_id")
        .eq("escala_id", escalaId)
        .eq("paramentado", true)
        .eq("status", "presente");
      if (error) throw error;
      // Quem confirmou pelo "Todos paramentados" aparece como sugestão
      const { data: ev } = await db
        .from("formacoes_eventos")
        .select("id")
        .eq("escala_id", escalaId)
        .maybeSingle();
      let confirmaram: string[] = [];
      if (ev?.id) {
        const { data: pe } = await db
          .from("presencas_eventos")
          .select("membro_id")
          .eq("evento_id", ev.id)
          .eq("confirmado_pelo_membro", true);
        confirmaram = ((pe ?? []) as { membro_id: string }[]).map((r) => r.membro_id);
      }
      return {
        registrados: ((conv ?? []) as { membro_id: string }[]).map((r) => r.membro_id),
        confirmaram,
      };
    },
  });

  useEffect(() => {
    if (data) setMarcados(new Set(data.registrados));
  }, [data]);

  const funcaoSet = useMemo(() => new Set(comFuncao), [comFuncao]);
  const confirmaramSet = useMemo(() => new Set(data?.confirmaram ?? []), [data]);

  const lista = useMemo(() => {
    const q = normalizar(busca.trim());
    return membros
      .filter((m) => !funcaoSet.has(m.id))
      .filter((m) => !q || normalizar(m.nome).includes(q))
      .sort((a, b) => {
        // marcados primeiro, depois quem confirmou, depois por nome
        const pa = marcados.has(a.id) ? 0 : confirmaramSet.has(a.id) ? 1 : 2;
        const pb = marcados.has(b.id) ? 0 : confirmaramSet.has(b.id) ? 1 : 2;
        return pa - pb || a.nome.localeCompare(b.nome);
      });
  }, [membros, funcaoSet, busca, marcados, confirmaramSet]);

  const salvar = useMutation({
    mutationFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: r, error } = await (supabase as any).rpc("coord_registrar_paramentados", {
        p_escala_id: escalaId,
        p_membro_ids: [...marcados],
      });
      if (error) throw error;
      return r as { total: number; novos: number; removidos: number };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["paramentados-solene", escalaId] });
      qc.invalidateQueries({ queryKey: ["escala-historico"] });
      toast.success(
        `Paramentados salvos: ${r.total} com presença` +
          (r.removidos ? ` (${r.removidos} retirado${r.removidos > 1 ? "s" : ""})` : "") +
          ".",
      );
    },
    onError: (e: unknown) => toast.error(supabaseErrorMessage(e)),
  });

  const mudou =
    !!data &&
    (marcados.size !== data.registrados.length ||
      data.registrados.some((id) => !marcados.has(id)));

  const alternar = (id: string) =>
    setMarcados((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <button
        type="button"
        className="w-full flex items-center justify-between px-4 py-3 bg-muted/30 hover:bg-muted/50 transition text-left"
        onClick={() => setAberto((v) => !v)}
      >
        <div className="flex items-center gap-2">
          <Shirt className="h-4 w-4 text-violet-600" />
          <span className="font-semibold text-sm">Paramentados sem função</span>
          <span className="text-xs text-muted-foreground">
            ({isLoading ? "…" : marcados.size} presente{marcados.size === 1 ? "" : "s"})
          </span>
        </div>
        <ChevronDown
          className={`h-4 w-4 text-muted-foreground transition-transform ${aberto ? "rotate-180" : ""}`}
        />
      </button>

      {aberto && (
        <div className="px-4 py-3 space-y-3">
          <p className="text-xs text-muted-foreground">
            Marque quem veio paramentado sem ter função nesta missa. Cada um recebe a
            mesma pontuação de presença de quem serviu com função. Quem tem função
            registra presença no bloco "Registrar presenças".
          </p>

          {marcados.size > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {membros
                .filter((m) => marcados.has(m.id))
                .sort((a, b) => a.nome.localeCompare(b.nome))
                .map((m) => (
                  <span
                    key={m.id}
                    className="inline-flex items-center gap-1 rounded-full bg-violet-100 text-violet-800 px-2 py-0.5 text-xs"
                  >
                    {m.nome}
                    <button
                      type="button"
                      onClick={() => alternar(m.id)}
                      aria-label={`Tirar ${m.nome}`}
                      className="hover:text-violet-950"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
            </div>
          )}

          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar membro"
              className="pl-8 h-9"
            />
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-border rounded-lg border">
            {lista.slice(0, 80).map((m) => (
              <label
                key={m.id}
                className="flex items-center gap-2.5 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40"
              >
                <Checkbox checked={marcados.has(m.id)} onCheckedChange={() => alternar(m.id)} />
                <span className="truncate flex-1">{m.nome}</span>
                {confirmaramSet.has(m.id) && (
                  <span className="text-[10px] text-emerald-700 shrink-0">confirmou que vinha</span>
                )}
              </label>
            ))}
            {lista.length === 0 && (
              <p className="px-3 py-3 text-xs text-muted-foreground">Nenhum membro encontrado.</p>
            )}
            {lista.length > 80 && (
              <p className="px-3 py-2 text-[11px] text-muted-foreground">
                Mostrando 80 de {lista.length}. Use a busca para achar os outros.
              </p>
            )}
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={!mudou || salvar.isPending}
              onClick={() => salvar.mutate()}
            >
              {salvar.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Salvar paramentados
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
