import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { format } from "date-fns";
import { Loader2, ClipboardList, Check, X, Clock } from "lucide-react";
import { toast } from "sonner";
import { useMembroAuth } from "@/hooks/use-membro-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dataComDia } from "@/lib/consulta-disponibilidade";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute("/portal-membro/disponibilidade")({
  component: PortalMembroConsultas,
  head: () => ({
    meta: [{ title: "Consultas de disponibilidade — Portal do Servidor" }],
  }),
});

type ConsultaMembro = {
  id: string;
  titulo: string;
  descricao: string | null;
  status: "aberta" | "encerrada";
  pode_responder: boolean;
  hora_inicio: string;
  hora_fim: string | null;
  local: string | null;
  tipo_missa_nome: string | null;
  prazo_resposta: string;
  recorrente?: boolean;
  respondido_em: string | null;
  observacao: string | null;
  datas: string[];
  funcoes: { ministerio_id: string; nome: string }[];
  respostas: { data: string; ministerio_id: string; disponivel: boolean }[];
};

type Mapa = Record<string, boolean | undefined>;
const chave = (data: string, mid: string) => `${data}|${mid}`;

function CartaoConsulta({
  c,
  membroId,
}: {
  c: ConsultaMembro;
  membroId: string;
}) {
  const qc = useQueryClient();
  const inicial: Mapa = {};
  for (const r of c.respostas)
    inicial[chave(r.data, r.ministerio_id)] = r.disponivel;
  const [mapa, setMapa] = useState<Mapa>(inicial);
  const [obs, setObs] = useState(c.observacao ?? "");
  const leitura = !c.pode_responder;

  const total = c.datas.length * c.funcoes.length;
  const respondidas = c.datas
    .flatMap((d) => c.funcoes.map((f) => mapa[chave(d, f.ministerio_id)]))
    .filter((v) => v !== undefined).length;
  const completo = respondidas === total;
  // Marcou "não posso" em tudo → a coordenação precisa de uma justificativa.
  const nenhumDia =
    completo &&
    total > 0 &&
    c.datas.every((d) =>
      c.funcoes.every((f) => mapa[chave(d, f.ministerio_id)] === false),
    );
  const faltaJustificativa = nenhumDia && obs.trim().length < 3;

  function definir(d: string, mid: string, v: boolean) {
    if (leitura) return;
    setMapa((m) => ({ ...m, [chave(d, mid)]: v }));
  }
  function todos(v: boolean, mid?: string) {
    if (leitura) return;
    setMapa((m) => {
      const n = { ...m };
      for (const d of c.datas)
        for (const f of c.funcoes)
          if (!mid || f.ministerio_id === mid) n[chave(d, f.ministerio_id)] = v;
      return n;
    });
  }

  const enviar = useMutation({
    mutationFn: async () => {
      const respostas = c.datas.flatMap((d) =>
        c.funcoes.map((f) => ({
          data: d,
          ministerio_id: f.ministerio_id,
          disponivel: mapa[chave(d, f.ministerio_id)] === true,
        })),
      );
      const { error } = await anyDb.rpc("membro_responder_consulta", {
        p_consulta_id: c.id,
        p_respostas: respostas,
        p_observacao: obs.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm-consultas", membroId] });
      toast.success(
        "Resposta enviada. Obrigado! Você pode alterar até o prazo.",
      );
    },
    onError: (e: Error) => {
      qc.invalidateQueries({ queryKey: ["pm-consultas", membroId] });
      toast.error(e.message);
    },
  });

  return (
    <section className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-border space-y-1">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="font-medium">{c.titulo}</h2>
          {c.respondido_em && (
            <span className="text-xs rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5">
              Respondida
            </span>
          )}
          {leitura && (
            <span className="text-xs rounded-full bg-slate-200 text-slate-700 px-2 py-0.5">
              {c.status === "encerrada" ? "Encerrada" : "Prazo encerrado"}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {c.hora_inicio.slice(0, 5)}
          {c.hora_fim ? `–${c.hora_fim.slice(0, 5)}` : ""}
          {c.tipo_missa_nome ? ` · ${c.tipo_missa_nome}` : ""}
          {c.local ? ` · ${c.local}` : ""}
        </p>
        {c.descricao && <p className="text-sm">{c.descricao}</p>}
        {c.recorrente && (
          <p className="text-xs text-muted-foreground">
            Celebração que se repete toda semana, sem data final. Responda por
            dia da semana.
          </p>
        )}
        <p className="text-xs flex items-center gap-1 text-muted-foreground">
          <Clock className="h-3 w-3" />{" "}
          {leitura ? "Prazo foi " : "Responda até "}
          {format(new Date(c.prazo_resposta), "dd/MM 'às' HH:mm")}
        </p>
      </div>

      <div className="p-4 space-y-3">
        {!leitura && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => todos(true)}
            >
              Posso em todas
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => todos(false)}
            >
              Não posso em nenhuma
            </Button>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="text-left font-medium py-1.5 pr-3">
                  {c.recorrente ? "Dia da semana" : "Data"}
                </th>
                {c.funcoes.map((f) => (
                  <th
                    key={f.ministerio_id}
                    className="font-medium px-2 py-1.5 text-center"
                  >
                    {f.nome}
                    {!leitura && c.funcoes.length > 1 && (
                      <span className="block font-normal">
                        <button
                          type="button"
                          className="text-primary hover:underline"
                          onClick={() => todos(true, f.ministerio_id)}
                        >
                          todas
                        </button>
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {c.datas.map((d) => (
                <tr key={d} className="border-t border-border">
                  <td className="py-2 pr-3 whitespace-nowrap font-medium">
                    {dataComDia(d)}
                  </td>
                  {c.funcoes.map((f) => {
                    const v = mapa[chave(d, f.ministerio_id)];
                    return (
                      <td key={f.ministerio_id} className="px-2 py-1.5">
                        <div className="flex justify-center gap-1">
                          <button
                            type="button"
                            disabled={leitura}
                            aria-label={`Posso — ${f.nome} em ${d}`}
                            aria-pressed={v === true}
                            onClick={() => definir(d, f.ministerio_id, true)}
                            className={`h-8 w-10 rounded-lg border flex items-center justify-center ${v === true ? "bg-emerald-600 border-emerald-600 text-white" : "border-border"} disabled:opacity-60`}
                          >
                            <Check className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            disabled={leitura}
                            aria-label={`Não posso — ${f.nome} em ${d}`}
                            aria-pressed={v === false}
                            onClick={() => definir(d, f.ministerio_id, false)}
                            className={`h-8 w-10 rounded-lg border flex items-center justify-center ${v === false ? "bg-rose-600 border-rose-600 text-white" : "border-border"} disabled:opacity-60`}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!leitura ? (
          <>
            {nenhumDia && (
              <p className="text-xs text-rose-700">
                Você marcou que não pode em nenhum dia. Explique o motivo para a
                coordenação (por exemplo, viagem ou trabalho).
              </p>
            )}
            <Input
              value={obs}
              maxLength={300}
              onChange={(e) => setObs(e.target.value)}
              aria-invalid={faltaJustificativa}
              placeholder={
                nenhumDia
                  ? "Justificativa (obrigatória)"
                  : "Observação para a coordenação (opcional)"
              }
            />
            <Button
              className="w-full h-11 rounded-xl"
              disabled={!completo || faltaJustificativa || enviar.isPending}
              onClick={() => enviar.mutate()}
            >
              {enviar.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              )}
              {completo
                ? faltaJustificativa
                  ? "Escreva a justificativa para enviar"
                  : c.respondido_em
                    ? "Atualizar resposta"
                    : "Enviar resposta"
                : `Faltam ${total - respondidas} respostas (sim ou não)`}
            </Button>
          </>
        ) : c.observacao ? (
          <p className="text-xs text-muted-foreground">
            Sua observação: {c.observacao}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function PortalMembroConsultas() {
  const { membro } = useMembroAuth();
  const {
    data: consultas = [],
    isLoading,
    error,
  } = useQuery<ConsultaMembro[]>({
    queryKey: ["pm-consultas", membro?.id],
    enabled: !!membro?.id,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("membro_listar_consultas");
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto pb-28 space-y-5">
      <div>
        <p className="text-xs font-medium tracking-[0.2em] uppercase text-gold">
          Portal
        </p>
        <h1 className="mt-1.5 font-serif text-3xl">
          Consultas de disponibilidade
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Quando a coordenação precisa saber quem consegue servir numa
          celebração, a pergunta aparece aqui. Sua resposta vale só para essa
          consulta e não muda suas indisponibilidades.
        </p>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Não foi possível carregar as consultas agora. Tente novamente em
          alguns minutos.
        </div>
      ) : consultas.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground space-y-2">
          <ClipboardList className="h-8 w-8 mx-auto opacity-50" />
          <p>Nenhuma consulta para você no momento.</p>
        </div>
      ) : (
        consultas.map((c) => (
          <CartaoConsulta
            key={`${c.id}-${c.respondido_em ?? ""}-${c.pode_responder}`}
            c={c}
            membroId={membro!.id}
          />
        ))
      )}
    </div>
  );
}
