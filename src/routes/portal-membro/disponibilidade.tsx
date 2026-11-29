import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import {
  Loader2,
  Sun,
  CalendarCheck2,
  GraduationCap,
  Infinity as InfinityIcon,
  AlertTriangle,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { useMembroAuth } from "@/hooks/use-membro-auth";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  DIA_SEMANA_LONGO,
  disponibilidadeExpirada,
  type VigenciaDisponibilidade,
} from "@/lib/disponibilidade-missa";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const Route = createFileRoute("/portal-membro/disponibilidade")({
  component: PortalMembroDisponibilidade,
  head: () => ({
    meta: [{ title: "Minha disponibilidade — Portal do Servidor" }],
  }),
});

type MissaForm = {
  id: string;
  nome: string;
  dia_semana: number;
  hora_inicio: string | null;
  local: string | null;
};
type Resposta = {
  missa_padrao_id: string;
  vigencia: VigenciaDisponibilidade;
  data_inicio: string;
  data_fim: string | null;
  observacao: string | null;
  updated_at: string;
};
type FormData = { missas: MissaForm[]; respostas: Resposta[] };
type Vigencia = {
  vigencia: VigenciaDisponibilidade;
  data_inicio: string;
  data_fim: string;
};

const hojeStr = () => format(new Date(), "yyyy-MM-dd");
const novaVigencia = (): Vigencia => ({
  vigencia: "sem_fim",
  data_inicio: hojeStr(),
  data_fim: "",
});
const fmtData = (d: string) => d.split("-").reverse().join("/");
const horaLabel = (h: string | null) =>
  h
    ? `${Number(h.slice(0, 2))}h${h.slice(3, 5) !== "00" ? h.slice(3, 5) : ""}`
    : "";

function validarVigencia(v: Vigencia): string | null {
  if (!v.data_inicio) return "Informe a partir de quando você pode servir.";
  if (v.vigencia === "ferias") {
    if (!v.data_fim) return "Informe até quando vão as suas férias.";
    if (v.data_fim < v.data_inicio)
      return "A data final das férias precisa ser depois da data inicial.";
    if (v.data_fim < hojeStr()) return "A data final das férias já passou.";
  }
  return null;
}

/** Bloco com a pergunta "só nas férias ou sem data de término?" */
function VigenciaEditor({
  value,
  onChange,
  compacto = false,
}: {
  value: Vigencia;
  onChange: (v: Vigencia) => void;
  compacto?: boolean;
}) {
  const opcoes: {
    v: VigenciaDisponibilidade;
    titulo: string;
    desc: string;
    icon: React.ReactNode;
  }[] = [
    {
      v: "sem_fim",
      titulo: "Sem data de término",
      desc: "Pode contar comigo até eu avisar que mudou.",
      icon: <InfinityIcon className="h-4 w-4" />,
    },
    {
      v: "ferias",
      titulo: "Só durante as minhas férias",
      desc: "Depois volto às aulas ou ao trabalho e não consigo mais.",
      icon: <GraduationCap className="h-4 w-4" />,
    },
  ];
  return (
    <div className="space-y-3">
      <div
        className={
          compacto ? "grid grid-cols-2 gap-2" : "grid gap-2 sm:grid-cols-2"
        }
      >
        {opcoes.map((o) => {
          const ativo = value.vigencia === o.v;
          return (
            <button
              key={o.v}
              type="button"
              onClick={() => onChange({ ...value, vigencia: o.v })}
              className={`text-left rounded-xl border p-3 transition-colors ${ativo ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/50"}`}
              aria-pressed={ativo}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                {o.icon}
                {o.titulo}
              </span>
              {!compacto && (
                <span className="block text-xs text-muted-foreground mt-1">
                  {o.desc}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs">
            {value.vigencia === "ferias" ? "Férias começam em" : "A partir de"}
          </Label>
          <Input
            type="date"
            value={value.data_inicio}
            onChange={(e) =>
              onChange({ ...value, data_inicio: e.target.value })
            }
            className="mt-1"
          />
        </div>
        {value.vigencia === "ferias" && (
          <div>
            <Label className="text-xs">Férias terminam em</Label>
            <Input
              type="date"
              value={value.data_fim}
              min={value.data_inicio || undefined}
              onChange={(e) => onChange({ ...value, data_fim: e.target.value })}
              className="mt-1"
            />
          </div>
        )}
      </div>
    </div>
  );
}

function PortalMembroDisponibilidade() {
  const { membro } = useMembroAuth();
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery<FormData>({
    queryKey: ["pm-disponibilidade-missa", membro?.id],
    enabled: !!membro?.id,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc(
        "membro_get_form_disponibilidade",
      );
      if (error) throw error;
      return (data ?? { missas: [], respostas: [] }) as FormData;
    },
  });

  const [selecionados, setSelecionados] = useState<Record<string, Vigencia>>(
    {},
  );
  const [geral, setGeral] = useState<Vigencia>(novaVigencia);
  const [porDia, setPorDia] = useState(false);
  const [observacao, setObservacao] = useState("");
  const [sujo, setSujo] = useState(false);

  // Carrega respostas salvas
  useEffect(() => {
    if (!data) return;
    const sel: Record<string, Vigencia> = {};
    for (const r of data.respostas) {
      sel[r.missa_padrao_id] = {
        vigencia: r.vigencia,
        data_inicio: r.data_inicio,
        data_fim: r.data_fim ?? "",
      };
    }
    setSelecionados(sel);
    const valores = Object.values(sel);
    const chave = (v: Vigencia) =>
      `${v.vigencia}|${v.data_inicio}|${v.data_fim}`;
    const iguais = valores.every(
      (v) => chave(v) === chave(valores[0] ?? novaVigencia()),
    );
    setPorDia(valores.length > 1 && !iguais);
    setGeral(valores[0] ?? novaVigencia());
    setObservacao(data.respostas.find((r) => r.observacao)?.observacao ?? "");
    setSujo(false);
  }, [data]);

  // Agrupa por horário (hoje só a missa das 6h, mas suporta outras missas opt-in)
  const grupos = useMemo(() => {
    const map = new Map<string, MissaForm[]>();
    for (const m of data?.missas ?? []) {
      const k = m.hora_inicio?.slice(0, 5) ?? "";
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(m);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([hora, missas]) => ({
        hora,
        missas: missas.sort((a, b) => a.dia_semana - b.dia_semana),
      }));
  }, [data]);

  const ultimaAtualizacao = useMemo(() => {
    const ds = (data?.respostas ?? []).map((r) => r.updated_at).sort();
    return ds.length ? ds[ds.length - 1] : null;
  }, [data]);

  const expiradas = useMemo(
    () =>
      (data?.respostas ?? []).filter((r) =>
        disponibilidadeExpirada(r, hojeStr()),
      ),
    [data],
  );

  function toggleDia(id: string) {
    setSujo(true);
    setSelecionados((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = { ...geral };
      return next;
    });
  }

  const salvar = useMutation({
    mutationFn: async () => {
      const ids = Object.keys(selecionados);
      const itens = ids.map((id) => {
        const v = porDia ? selecionados[id] : geral;
        return {
          missa_padrao_id: id,
          vigencia: v.vigencia,
          data_inicio: v.data_inicio,
          data_fim: v.vigencia === "ferias" ? v.data_fim : null,
          observacao: observacao.trim() || null,
        };
      });
      for (const id of ids) {
        const erro = validarVigencia(porDia ? selecionados[id] : geral);
        if (erro) {
          const m = data?.missas.find((x) => x.id === id);
          throw new Error(
            porDia && m ? `${DIA_SEMANA_LONGO[m.dia_semana]}: ${erro}` : erro,
          );
        }
      }
      const { error } = await anyDb.rpc(
        "membro_salvar_disponibilidades_missa",
        { p_itens: itens },
      );
      if (error) throw error;
      return ids.length;
    },
    onSuccess: (total) => {
      qc.invalidateQueries({
        queryKey: ["pm-disponibilidade-missa", membro?.id],
      });
      setSujo(false);
      toast.success(
        total === 0
          ? "Pronto. Registramos que, por enquanto, você não consegue servir nesses horários."
          : "Disponibilidade salva. Obrigado! A coordenação vai usar isso para montar a escala.",
      );
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível salvar."),
  });

  const totalSel = Object.keys(selecionados).length;

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto pb-28 space-y-5">
      <div>
        <p className="text-xs font-medium tracking-[0.2em] uppercase text-gold">
          Portal
        </p>
        <h1 className="mt-1.5 font-serif text-3xl">Minha disponibilidade</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Marque os dias da semana em que você consegue servir. A escala dessas
          missas é montada só com quem respondeu aqui.
        </p>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Não foi possível carregar o formulário agora. Tente novamente em
          alguns minutos.
        </div>
      ) : grupos.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          Nenhuma missa está pedindo disponibilidade no momento.
        </div>
      ) : (
        <>
          {expiradas.length > 0 && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-4 text-sm flex gap-3">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Suas férias informadas terminaram em{" "}
                {fmtData(expiradas[0].data_fim!)}, então você não está mais
                sendo escalado nesses dias. Se ainda consegue servir, atualize
                abaixo.
              </span>
            </div>
          )}

          {grupos.map((g) => (
            <section
              key={g.hora}
              className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-border flex items-center gap-3">
                <div className="h-9 w-9 rounded-xl bg-amber-500/15 text-amber-600 flex items-center justify-center">
                  <Sun className="h-5 w-5" />
                </div>
                <div>
                  <p className="font-medium">Missa das {horaLabel(g.hora)}</p>
                  <p className="text-xs text-muted-foreground">
                    Em quais dias você consegue servir?
                  </p>
                </div>
              </div>
              <div className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-2">
                {g.missas.map((m) => {
                  const marcado = !!selecionados[m.id];
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => toggleDia(m.id)}
                      aria-pressed={marcado}
                      className={`flex items-center justify-between rounded-xl border px-3 py-3 text-sm font-medium transition-colors ${marcado ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/50"}`}
                    >
                      {DIA_SEMANA_LONGO[m.dia_semana]}
                      {marcado && <Check className="h-4 w-4" />}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}

          {totalSel > 0 && (
            <section className="rounded-2xl border border-border bg-card shadow-sm p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-medium flex items-center gap-2">
                    <CalendarCheck2 className="h-4 w-4 text-primary" /> Até
                    quando vale?
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Se você só consegue enquanto está de férias, informe as
                    datas para não ser escalado depois que as aulas voltarem.
                  </p>
                </div>
              </div>

              {!porDia && (
                <VigenciaEditor
                  value={geral}
                  onChange={(v) => {
                    setGeral(v);
                    setSujo(true);
                  }}
                />
              )}

              {totalSel > 1 && (
                <div className="flex items-center justify-between rounded-xl bg-muted/40 px-3 py-2.5">
                  <span className="text-sm">
                    Quero informar um período diferente para cada dia
                  </span>
                  <Switch
                    checked={porDia}
                    onCheckedChange={(v) => {
                      setSujo(true);
                      setPorDia(v);
                      if (v)
                        setSelecionados((prev) =>
                          Object.fromEntries(
                            Object.keys(prev).map((k) => [k, { ...geral }]),
                          ),
                        );
                    }}
                  />
                </div>
              )}

              {porDia && (
                <div className="space-y-4">
                  {(data?.missas ?? [])
                    .filter((m) => selecionados[m.id])
                    .map((m) => (
                      <div
                        key={m.id}
                        className="rounded-xl border border-border p-3 space-y-2"
                      >
                        <p className="text-sm font-medium">
                          {DIA_SEMANA_LONGO[m.dia_semana]} ·{" "}
                          {horaLabel(m.hora_inicio)}
                        </p>
                        <VigenciaEditor
                          compacto
                          value={selecionados[m.id]}
                          onChange={(v) => {
                            setSujo(true);
                            setSelecionados((prev) => ({ ...prev, [m.id]: v }));
                          }}
                        />
                      </div>
                    ))}
                </div>
              )}

              <div>
                <Label className="text-xs">
                  Observação para a coordenação (opcional)
                </Label>
                <Input
                  value={observacao}
                  maxLength={200}
                  placeholder="Ex.: na quarta só consigo a partir de janeiro"
                  onChange={(e) => {
                    setObservacao(e.target.value);
                    setSujo(true);
                  }}
                  className="mt-1"
                />
              </div>
            </section>
          )}

          <div className="sticky bottom-20 lg:bottom-4 z-10">
            <Button
              className="w-full h-12 rounded-xl text-base shadow-lg"
              disabled={
                salvar.isPending || (!sujo && (data?.respostas.length ?? 0) > 0)
              }
              onClick={() => salvar.mutate()}
            >
              {salvar.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              )}
              {totalSel === 0
                ? "Não consigo servir em nenhum desses dias"
                : `Salvar ${totalSel} ${totalSel === 1 ? "dia" : "dias"}`}
            </Button>
            {ultimaAtualizacao && !sujo && (
              <p className="text-center text-xs text-muted-foreground mt-2">
                Respostas salvas em{" "}
                {format(new Date(ultimaAtualizacao), "dd/MM/yyyy 'às' HH:mm")}.
                Você pode alterar quando quiser.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
