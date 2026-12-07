// Passo de conferência das Missas Solenes no Assistente de Geração.
// Antes de gerar, a coordenação confirma quais missas do período são solenes, quais
// têm "Todos paramentados", e vê quem pode ser escalado pelo critério da formação.

import { useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Crown, GraduationCap, AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { CelebracaoPreview } from "@/biblioteca/plano-geracao";
import type { UltimaFormacao } from "@/biblioteca/formacao-solene";

type Props = {
  celebracoes: CelebracaoPreview[];
  /** Altera uma celebração pelo índice absoluto na lista. */
  onAlterar: (idx: number, patch: Partial<CelebracaoPreview>) => void;
  ultimaFormacao: UltimaFormacao | null | undefined;
  carregandoFormacao: boolean;
  erroFormacao?: string | null;
  nomes: Record<string, string>;
  conferido: boolean;
  onConferido: (v: boolean) => void;
};

function rotulo(cel: CelebracaoPreview): string {
  const data = format(new Date(cel.data + "T00:00:00"), "EEE dd/MM", {
    locale: ptBR,
  });
  return `${data}${cel.hora_inicio ? ` ${cel.hora_inicio.slice(0, 5)}` : ""} · ${cel.titulo}`;
}

function ehSoleneCel(cel: CelebracaoPreview): boolean {
  return cel.solene || cel.tem_bispo;
}

export function PainelMissasSolenes({
  celebracoes,
  onAlterar,
  ultimaFormacao,
  carregandoFormacao,
  erroFormacao,
  nomes,
  conferido,
  onConferido,
}: Props) {
  const [verPresentes, setVerPresentes] = useState(false);
  const [adicionar, setAdicionar] = useState("");
  const solenes = celebracoes
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => ehSoleneCel(c));
  const outras = celebracoes
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => !ehSoleneCel(c));
  const presentesNomes = (ultimaFormacao?.presentes ?? [])
    .map((id) => nomes[id] ?? "Membro")
    .sort((a, b) => a.localeCompare(b));

  return (
    <div className="rounded-xl border-2 border-amber-300 dark:border-amber-700 bg-amber-50/60 dark:bg-amber-950/20 px-4 py-3 space-y-3">
      <div className="flex items-start gap-2">
        <Crown className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <h3 className="text-sm font-semibold">
            Há alguma Missa Solene neste período?
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Confira antes de gerar. Nas Missas Solenes todas as funções são
            distribuídas por mérito e só entra quem teve presença confirmada na
            última formação.
          </p>
        </div>
      </div>

      {/* Critério da formação */}
      <div className="rounded-lg bg-background/70 border px-3 py-2 text-xs space-y-1">
        <div className="flex items-center gap-1.5 font-medium">
          <GraduationCap className="h-3.5 w-3.5 text-primary" />
          Critério da formação
        </div>
        {carregandoFormacao ? (
          <p className="text-muted-foreground">Carregando a última formação…</p>
        ) : erroFormacao ? (
          <p className="text-red-600 dark:text-red-400">
            Não foi possível ler a última formação: {erroFormacao}
          </p>
        ) : ultimaFormacao ? (
          <>
            <p>
              Última formação: <strong>{ultimaFormacao.titulo}</strong>
              {ultimaFormacao.data_inicio && (
                <>
                  {" "}
                  em{" "}
                  {format(new Date(ultimaFormacao.data_inicio), "dd/MM/yyyy")}
                </>
              )}
              {" · "}
              {ultimaFormacao.presentes.length} membro(s) com presença
              confirmada.
            </p>
            <button
              type="button"
              className="text-primary underline"
              onClick={() => setVerPresentes((v) => !v)}
            >
              {verPresentes ? "Esconder" : "Ver"} quem pode servir nas solenes
            </button>
            {verPresentes && (
              <p className="text-muted-foreground leading-relaxed">
                {presentesNomes.join(", ")}
              </p>
            )}
          </>
        ) : (
          <p className="flex items-start gap-1 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            Nenhuma formação com lista de presença confirmada. Sem essa lista,
            o critério da formação não é aplicado. Em Formações, marque as
            presenças da última formação e confirme a lista antes de gerar.
          </p>
        )}
      </div>

      {/* Lista de solenes */}
      {solenes.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Nenhuma missa do período está marcada como solene.
        </p>
      ) : (
        <div className="space-y-1.5">
          {solenes.map(({ c, idx }) => (
            <div
              key={c._id}
              className="flex items-center gap-2 rounded-lg bg-background border px-3 py-2"
            >
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold truncate">{rotulo(c)}</p>
                <label className="flex items-center gap-1.5 mt-1 cursor-pointer">
                  <Checkbox
                    checked={!!c.todos_paramentados}
                    onCheckedChange={(v) =>
                      onAlterar(idx, { todos_paramentados: v === true })
                    }
                  />
                  <span className="text-[11px]">
                    👘 Todos paramentados (toda a pastoral é avisada ao
                    publicar)
                  </span>
                </label>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs shrink-0"
                title="Não é solene"
                onClick={() =>
                  onAlterar(idx, {
                    solene: false,
                    tem_bispo: false,
                    todos_paramentados: false,
                    tipo:
                      c.tipo === "missa_solene" || c.tipo === "com_bispo"
                        ? "missa"
                        : c.tipo,
                  })
                }
              >
                <X className="h-3 w-3 mr-1" />
                Não é solene
              </Button>
            </div>
          ))}
        </div>
      )}

      {outras.length > 0 && (
        <div className="flex items-center gap-2">
          <select
            className="flex-1 h-8 rounded-md border bg-background px-2 text-xs"
            value={adicionar}
            onChange={(e) => setAdicionar(e.target.value)}
          >
            <option value="">Marcar outra missa como solene…</option>
            {outras.map(({ c, idx }) => (
              <option key={c._id} value={String(idx)}>
                {rotulo(c)}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            disabled={adicionar === ""}
            onClick={() => {
              onAlterar(Number(adicionar), { solene: true });
              setAdicionar("");
              onConferido(false);
            }}
          >
            Marcar
          </Button>
        </div>
      )}

      <label className="flex items-center gap-2 cursor-pointer pt-1 border-t border-amber-200 dark:border-amber-800">
        <Checkbox
          checked={conferido}
          onCheckedChange={(v) => onConferido(v === true)}
        />
        <span className="text-xs font-medium">
          Conferi as Missas Solenes e os paramentados deste período
        </span>
      </label>
    </div>
  );
}
