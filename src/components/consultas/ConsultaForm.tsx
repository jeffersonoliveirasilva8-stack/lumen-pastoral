import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, X, Users, CalendarPlus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DIA_SEMANA_CURTO,
  LIMITE_DATAS,
  dataComDia,
  datasRecorrentes,
  expandirDatas,
  sugerirTipoMissaAtilio,
} from "@/lib/consulta-disponibilidade";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

type Opcao = { id: string; nome: string };

export type ConsultaEdicao = {
  id: string;
  status: "rascunho" | "aberta" | "encerrada";
  titulo: string;
  descricao: string | null;
  tipo_missa_id: string | null;
  hora_inicio: string;
  hora_fim: string | null;
  local: string | null;
  prazo_resposta: string;
  publico: "todos" | "grupos";
  filtro_ministerio_ids: string[];
  filtro_atuacao_ids: string[];
  datas: string[];
  recorrente?: boolean;
  funcoes: { ministerio_id: string; quantidade: number }[];
};

function paraInputLocal(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function prazoPadrao(): string {
  const d = new Date(Date.now() + 3 * 86_400_000);
  d.setHours(20, 0, 0, 0);
  return paraInputLocal(d.toISOString());
}

const selectCls =
  "mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:border-ring disabled:opacity-60";

function Chip({
  ativo,
  onClick,
  children,
  disabled,
}: {
  ativo: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={ativo}
      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-60 ${
        ativo
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border hover:bg-muted/50"
      }`}
    >
      {children}
    </button>
  );
}

export function ConsultaForm({
  open,
  onClose,
  paroquiaId,
  consulta,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  paroquiaId: string;
  consulta: ConsultaEdicao | null;
  onSaved: (id: string, publicada: boolean) => void;
}) {
  const qc = useQueryClient();
  // Consulta aberta: só título, descrição, local e prazo mudam (o resto trava as respostas).
  const parcial = consulta?.status === "aberta";

  const [titulo, setTitulo] = useState("");
  const [descricao, setDescricao] = useState("");
  const [tipoMissaId, setTipoMissaId] = useState("");
  const [horaInicio, setHoraInicio] = useState("06:00");
  const [horaFim, setHoraFim] = useState("");
  const [local, setLocal] = useState("");
  const [prazo, setPrazo] = useState(prazoPadrao());
  const [publico, setPublico] = useState<"todos" | "grupos">("todos");
  const [filtroMin, setFiltroMin] = useState<string[]>([]);
  const [filtroAtu, setFiltroAtu] = useState<string[]>([]);
  const [funcoes, setFuncoes] = useState<
    { ministerio_id: string; quantidade: number }[]
  >([]);
  const [inicio, setInicio] = useState("");
  const [fim, setFim] = useState("");
  const [diasSemana, setDiasSemana] = useState<number[]>([]);
  const [extras, setExtras] = useState<string[]>([]);
  const [excluidas, setExcluidas] = useState<string[]>([]);
  const [novaData, setNovaData] = useState("");
  // Sem data final: o membro responde por dia da semana, até a coordenação encerrar.
  const [recorrente, setRecorrente] = useState(false);

  const { data: ministerios = [] } = useQuery<Opcao[]>({
    queryKey: ["cons-ministerios", paroquiaId],
    enabled: open,
    queryFn: async () => {
      const { data } = await anyDb
        .from("ministerios")
        .select("id, nome")
        .eq("paroquia_id", paroquiaId)
        .eq("ativo", true)
        .order("nome");
      return data ?? [];
    },
  });
  const { data: atuacoes = [] } = useQuery<Opcao[]>({
    queryKey: ["cons-atuacoes", paroquiaId],
    enabled: open,
    queryFn: async () => {
      const { data } = await anyDb
        .from("atuacoes_pastorais")
        .select("id, nome")
        .eq("paroquia_id", paroquiaId)
        .eq("ativo", true)
        .order("ordem");
      return data ?? [];
    },
  });
  const { data: tiposMissa = [] } = useQuery<Opcao[]>({
    queryKey: ["cons-tipos-missa", paroquiaId],
    enabled: open,
    queryFn: async () => {
      const { data } = await anyDb
        .from("tipos_missa")
        .select("id, nome")
        .eq("paroquia_id", paroquiaId)
        .eq("ativo", true)
        .order("ordem");
      return data ?? [];
    },
  });

  // Carrega (ou zera) o formulário ao abrir
  useEffect(() => {
    if (!open) return;
    if (consulta) {
      setTitulo(consulta.titulo);
      setDescricao(consulta.descricao ?? "");
      setTipoMissaId(consulta.tipo_missa_id ?? "");
      setHoraInicio(consulta.hora_inicio.slice(0, 5));
      setHoraFim(consulta.hora_fim?.slice(0, 5) ?? "");
      setLocal(consulta.local ?? "");
      setPrazo(paraInputLocal(consulta.prazo_resposta));
      setPublico(consulta.publico);
      setFiltroMin(consulta.filtro_ministerio_ids);
      setFiltroAtu(consulta.filtro_atuacao_ids);
      setFuncoes(consulta.funcoes);
      setInicio("");
      setFim("");
      setRecorrente(!!consulta.recorrente);
      setDiasSemana(
        consulta.recorrente
          ? consulta.datas.map((d) => new Date(`${d}T00:00:00Z`).getUTCDay())
          : [],
      );
      setExtras(consulta.recorrente ? [] : consulta.datas);
      setExcluidas([]);
    } else {
      setTitulo("");
      setDescricao("");
      setTipoMissaId("");
      setHoraInicio("06:00");
      setHoraFim("");
      setLocal("");
      setPrazo(prazoPadrao());
      setPublico("todos");
      setFiltroMin([]);
      setFiltroAtu([]);
      setFuncoes([]);
      setRecorrente(false);
      setInicio("");
      setFim("");
      setDiasSemana([]);
      setExtras([]);
      setExcluidas([]);
    }
    setNovaData("");
  }, [open, consulta]);

  // Conveniência: sugere o tipo de missa do Padre Atilio ao criar
  useEffect(() => {
    if (!open || consulta || tipoMissaId || tiposMissa.length === 0) return;
    const sug = sugerirTipoMissaAtilio(tiposMissa);
    if (sug) setTipoMissaId(sug.id);
  }, [open, consulta, tiposMissa, tipoMissaId]);

  async function carregarFuncoesDoTipo(tipoId: string, soSeVazio: boolean) {
    if (!tipoId || (soSeVazio && funcoes.length > 0)) return;
    const { data } = await anyDb
      .from("tipo_missa_funcoes")
      .select("ministerio_id, quantidade_min")
      .eq("tipo_missa_id", tipoId);
    const lista = (
      (data ?? []) as { ministerio_id: string; quantidade_min: number }[]
    )
      .filter((f) => ministerios.some((m) => m.id === f.ministerio_id))
      .map((f) => ({
        ministerio_id: f.ministerio_id,
        quantidade: Math.max(1, f.quantidade_min ?? 1),
      }));
    if (lista.length > 0) setFuncoes(lista);
    else if (!soSeVazio)
      toast.info("Esse tipo de missa não tem funções cadastradas.");
  }

  const datas = useMemo(
    () =>
      parcial
        ? (consulta?.datas ?? [])
        : recorrente
          ? datasRecorrentes(diasSemana)
          : expandirDatas({ inicio, fim, diasSemana, extras, excluidas }),
    [parcial, consulta, recorrente, inicio, fim, diasSemana, extras, excluidas],
  );

  const funcaoIds = funcoes.map((f) => f.ministerio_id);
  const { data: previa } = useQuery<number>({
    queryKey: [
      "cons-previa",
      paroquiaId,
      funcaoIds.join(","),
      publico,
      filtroMin.join(","),
      filtroAtu.join(","),
    ],
    enabled:
      open &&
      !parcial &&
      funcaoIds.length > 0 &&
      (publico === "todos" || filtroMin.length > 0 || filtroAtu.length > 0),
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("coord_previa_destinatarios", {
        p_paroquia_id: paroquiaId,
        p_funcoes: funcaoIds,
        p_publico: publico,
        p_min: filtroMin,
        p_atu: filtroAtu,
      });
      if (error) throw error;
      return (data?.total ?? 0) as number;
    },
  });

  function toggle<T>(lista: T[], set: (v: T[]) => void, v: T) {
    set(lista.includes(v) ? lista.filter((x) => x !== v) : [...lista, v]);
  }

  function retirarData(d: string) {
    setExtras((e) => e.filter((x) => x !== d));
    setExcluidas((e) => (e.includes(d) ? e : [...e, d]));
  }

  function adicionarData() {
    if (!novaData) return;
    setExcluidas((e) => e.filter((x) => x !== novaData));
    setExtras((e) => (e.includes(novaData) ? e : [...e, novaData]));
    setNovaData("");
  }

  function dados() {
    return {
      titulo,
      descricao,
      tipo_missa_id: tipoMissaId || null,
      hora_inicio: horaInicio,
      hora_fim: horaFim || null,
      local,
      prazo_resposta: new Date(prazo).toISOString(),
      publico,
      filtro_ministerio_ids: filtroMin,
      filtro_atuacao_ids: filtroAtu,
      datas,
      recorrente,
      funcoes,
    };
  }

  const salvar = useMutation({
    mutationFn: async (publicar: boolean) => {
      if (!parcial) {
        if (datas.length === 0)
          throw new Error(
            recorrente
              ? "Escolha ao menos um dia da semana."
              : "Escolha ao menos uma data: preencha o período (de/até) e os dias da semana, ou adicione uma data avulsa.",
          );
        if (datas.length > LIMITE_DATAS)
          throw new Error(`No máximo ${LIMITE_DATAS} datas por consulta.`);
        if (funcoes.length === 0)
          throw new Error("Escolha ao menos uma função necessária.");
      }
      if (!prazo || Number.isNaN(new Date(prazo).getTime()))
        throw new Error("Informe o prazo de resposta.");
      if (
        parcial &&
        consulta &&
        prazo < paraInputLocal(consulta.prazo_resposta)
      )
        throw new Error(
          "Depois de publicada, o prazo só pode ser prorrogado, nunca reduzido.",
        );
      const { data, error } = await anyDb.rpc("coord_salvar_consulta", {
        p_paroquia_id: paroquiaId,
        p_consulta_id: consulta?.id ?? null,
        p_dados: dados(),
      });
      if (error) throw error;
      const id = data.id as string;
      if (publicar) {
        const { error: e2 } = await anyDb.rpc("coord_publicar_consulta", {
          p_consulta_id: id,
        });
        if (e2)
          throw new Error(
            `Salvo como rascunho, mas não foi possível publicar: ${e2.message}`,
          );
      }
      return { id, publicada: publicar };
    },
    onSuccess: ({ id, publicada }) => {
      qc.invalidateQueries({ queryKey: ["cons-lista", paroquiaId] });
      qc.invalidateQueries({ queryKey: ["cons-painel", id] });
      toast.success(
        publicada
          ? "Consulta publicada. Os membros foram notificados."
          : "Consulta salva.",
      );
      onSaved(id, publicada);
    },
    onError: (e: Error) => {
      qc.invalidateQueries({ queryKey: ["cons-lista", paroquiaId] });
      toast.error(e.message);
    },
  });

  const nomeMin = (id: string) =>
    ministerios.find((m) => m.id === id)?.nome ?? "—";

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {consulta
              ? parcial
                ? "Ajustar consulta aberta"
                : "Editar rascunho"
              : "Nova consulta de disponibilidade"}
          </DialogTitle>
        </DialogHeader>

        {parcial && (
          <p className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 px-3 py-2 text-xs">
            Esta consulta já foi enviada. Só dá para mudar título, descrição,
            local e prazo, e o prazo só pode ser prorrogado, nunca reduzido.
            Para mudar datas, funções ou público, encerre e crie outra.
          </p>
        )}

        <div className="space-y-5">
          <div className="space-y-3">
            <div>
              <Label>Título</Label>
              <Input
                value={titulo}
                onChange={(e) => setTitulo(e.target.value)}
                maxLength={120}
                placeholder="Ex.: Missa das 6h — dezembro"
                className="mt-1"
              />
            </div>
            <div>
              <Label>Descrição (opcional)</Label>
              <Textarea
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
                rows={2}
                maxLength={1000}
                className="mt-1"
                placeholder="Contexto para os membros"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Horário de início</Label>
                <Input
                  type="time"
                  value={horaInicio}
                  onChange={(e) => setHoraInicio(e.target.value)}
                  disabled={parcial}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Horário final (opcional)</Label>
                <Input
                  type="time"
                  value={horaFim}
                  onChange={(e) => setHoraFim(e.target.value)}
                  disabled={parcial}
                  className="mt-1"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Tipo de missa</Label>
                <select
                  className={selectCls}
                  value={tipoMissaId}
                  disabled={parcial}
                  onChange={(e) => {
                    setTipoMissaId(e.target.value);
                    carregarFuncoesDoTipo(e.target.value, true);
                  }}
                >
                  <option value="">Sem tipo definido</option>
                  {tiposMissa.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.nome}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label>Local (opcional)</Label>
                <Input
                  value={local}
                  onChange={(e) => setLocal(e.target.value)}
                  className="mt-1"
                  placeholder="Matriz"
                />
              </div>
            </div>
            <div>
              <Label>Prazo para responder</Label>
              <Input
                type="datetime-local"
                value={prazo}
                min={
                  parcial && consulta
                    ? paraInputLocal(consulta.prazo_resposta)
                    : undefined
                }
                onChange={(e) => setPrazo(e.target.value)}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Depois deste horário, ninguém mais consegue responder.
                {parcial && " Só é possível prorrogar, não reduzir."}
              </p>
            </div>
          </div>

          {/* Datas */}
          {!parcial && (
            <section className="rounded-xl border border-border p-4 space-y-3">
              <p className="text-sm font-medium flex items-center gap-2">
                <CalendarPlus className="h-4 w-4" /> Datas da celebração
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Chip ativo={!recorrente} onClick={() => setRecorrente(false)}>
                  Datas definidas
                </Chip>
                <Chip ativo={recorrente} onClick={() => setRecorrente(true)}>
                  Sem data final (toda semana)
                </Chip>
              </div>
              {recorrente && (
                <p className="text-xs text-muted-foreground">
                  Para celebrações que se repetem sem data para terminar. O
                  membro responde por dia da semana e função, e vale até você
                  encerrar a consulta.
                </p>
              )}
              <div className={recorrente ? "hidden" : "grid grid-cols-2 gap-3"}>
                <div>
                  <Label className="text-xs">Período: de</Label>
                  <Input
                    type="date"
                    value={inicio}
                    onChange={(e) => setInicio(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">até</Label>
                  <Input
                    type="date"
                    value={fim}
                    min={inicio || undefined}
                    onChange={(e) => setFim(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">
                  {recorrente
                    ? "Dias da semana da celebração"
                    : "Dias da semana do período"}
                </Label>
                <div className="flex flex-wrap gap-1.5 mt-1">
                  {DIA_SEMANA_CURTO.map((d, i) => (
                    <Chip
                      key={d}
                      ativo={diasSemana.includes(i)}
                      onClick={() => toggle(diasSemana, setDiasSemana, i)}
                    >
                      {d}
                    </Chip>
                  ))}
                  <Chip
                    ativo={false}
                    onClick={() => setDiasSemana([1, 2, 3, 4, 5, 6])}
                  >
                    Seg a Sáb
                  </Chip>
                </div>
              </div>
              <div className={recorrente ? "hidden" : "flex items-end gap-2"}>
                <div className="flex-1">
                  <Label className="text-xs">Adicionar data avulsa</Label>
                  <Input
                    type="date"
                    value={novaData}
                    onChange={(e) => setNovaData(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={adicionarData}
                  disabled={!novaData}
                >
                  Adicionar
                </Button>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">
                  {recorrente
                    ? `${datas.length} ${datas.length === 1 ? "dia" : "dias"} da semana na consulta.`
                    : `${datas.length} ${datas.length === 1 ? "data" : "datas"} na consulta (máx. ${LIMITE_DATAS}). Toque no X para retirar uma data.`}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {datas.map((d) => (
                    <span
                      key={d}
                      className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs"
                    >
                      {dataComDia(d)}
                      {!recorrente && (
                        <button
                          type="button"
                          aria-label={`Retirar ${d}`}
                          onClick={() => retirarData(d)}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
                {excluidas.length > 0 && (
                  <button
                    type="button"
                    className="mt-2 text-xs text-primary hover:underline"
                    onClick={() => setExcluidas([])}
                  >
                    Restaurar {excluidas.length}{" "}
                    {excluidas.length === 1
                      ? "data retirada"
                      : "datas retiradas"}
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Funções */}
          <section className="rounded-xl border border-border p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">Funções necessárias</p>
              {!parcial && tipoMissaId && (
                <button
                  type="button"
                  className="text-xs text-primary hover:underline"
                  onClick={() => carregarFuncoesDoTipo(tipoMissaId, false)}
                >
                  Usar as funções do tipo de missa
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ministerios.map((m) => (
                <Chip
                  key={m.id}
                  disabled={parcial}
                  ativo={funcaoIds.includes(m.id)}
                  onClick={() =>
                    setFuncoes((f) =>
                      f.some((x) => x.ministerio_id === m.id)
                        ? f.filter((x) => x.ministerio_id !== m.id)
                        : [...f, { ministerio_id: m.id, quantidade: 1 }],
                    )
                  }
                >
                  {m.nome}
                </Chip>
              ))}
            </div>
            {funcoes.length > 0 && (
              <div className="space-y-1.5">
                {funcoes.map((f) => (
                  <div
                    key={f.ministerio_id}
                    className="flex items-center justify-between text-sm"
                  >
                    <span>{nomeMin(f.ministerio_id)}</span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      vagas
                      <Input
                        type="number"
                        min={1}
                        max={20}
                        value={f.quantidade}
                        disabled={parcial}
                        className="h-8 w-16"
                        onChange={(e) =>
                          setFuncoes((l) =>
                            l.map((x) =>
                              x.ministerio_id === f.ministerio_id
                                ? {
                                    ...x,
                                    quantidade: Math.max(
                                      1,
                                      Math.min(20, Number(e.target.value) || 1),
                                    ),
                                  }
                                : x,
                            ),
                          )
                        }
                      />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Público */}
          {!parcial && (
            <section className="rounded-xl border border-border p-4 space-y-3">
              <p className="text-sm font-medium flex items-center gap-2">
                <Users className="h-4 w-4" /> Quem recebe
              </p>
              <div className="flex gap-2">
                <Chip
                  ativo={publico === "todos"}
                  onClick={() => setPublico("todos")}
                >
                  Todos os membros
                </Chip>
                <Chip
                  ativo={publico === "grupos"}
                  onClick={() => setPublico("grupos")}
                >
                  Só determinados grupos
                </Chip>
              </div>
              <p className="text-xs text-muted-foreground">
                Recebem a consulta os membros ativos, com conta no portal, que
                exercem pelo menos uma das funções acima. A lista é congelada no
                momento da publicação.
              </p>
              {publico === "grupos" && (
                <div className="space-y-3">
                  <div>
                    <Label className="text-xs">
                      Função (qualquer uma das marcadas)
                    </Label>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {ministerios.map((m) => (
                        <Chip
                          key={m.id}
                          ativo={filtroMin.includes(m.id)}
                          onClick={() => toggle(filtroMin, setFiltroMin, m.id)}
                        >
                          {m.nome}
                        </Chip>
                      ))}
                    </div>
                  </div>
                  <div>
                    <Label className="text-xs">
                      Atuação (qualquer uma das marcadas)
                    </Label>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {atuacoes.map((a) => (
                        <Chip
                          key={a.id}
                          ativo={filtroAtu.includes(a.id)}
                          onClick={() => toggle(filtroAtu, setFiltroAtu, a.id)}
                        >
                          {a.nome}
                        </Chip>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Se marcar Função e Atuação, o membro precisa atender às
                      duas.
                    </p>
                  </div>
                </div>
              )}
              {previa !== undefined && (
                <p className="text-sm">
                  <strong>{previa}</strong>{" "}
                  {previa === 1 ? "membro receberia" : "membros receberiam"}{" "}
                  esta consulta.
                </p>
              )}
            </section>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={salvar.isPending}>
            Cancelar
          </Button>
          <Button
            variant="outline"
            onClick={() => salvar.mutate(false)}
            disabled={salvar.isPending || titulo.trim().length < 3}
          >
            {salvar.isPending && (
              <Loader2 className="h-4 w-4 animate-spin mr-1" />
            )}
            {parcial ? "Salvar ajustes" : "Salvar rascunho"}
          </Button>
          {!parcial && (
            <Button
              onClick={() => salvar.mutate(true)}
              disabled={salvar.isPending || titulo.trim().length < 3}
            >
              Salvar e publicar
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
