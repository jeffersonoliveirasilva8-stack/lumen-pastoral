// Formações: lista de presença confirmada, o que foi aplicado, materiais de apoio
// (arquivos e links) e relatório de presença (PDF / compartilhar / aviso no portal).
// Migration 259.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  CheckCircle2,
  ExternalLink,
  FileDown,
  FileText,
  Link2,
  Loader2,
  Lock,
  LockOpen,
  Paperclip,
  Send,
  Share2,
  Trash2,
  XCircle,
  Upload,
  Copy,
  Eye,
  EyeOff,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { supabaseErrorMessage } from "@/lib/supabase-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  gerarRelatorioFormacaoPDF,
  nomeArquivoRelatorio,
  textoResumoRelatorio,
  type RelatorioFormacao,
} from "@/lib/formacao-relatorio-pdf";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

export const FORMACOES_BUCKET = "formacoes-materiais";
const MAX_BYTES = 20 * 1024 * 1024;

export type FormacaoDetalhe = {
  id: string;
  paroquia_id: string;
  titulo: string;
  tipo: string;
  data_inicio: string;
  local: string | null;
  descricao: string | null;
  responsaveis_nomes: string | null;
  conteudo_aplicado: string | null;
  conteudo_aplicado_em: string | null;
  presenca_confirmada_em: string | null;
  presenca_confirmada_por: string | null;
  confirmada_por_nome: string | null;
};

export type MaterialFormacao = {
  id: string;
  titulo: string;
  tipo: string;
  descricao: string | null;
  url: string | null;
  arquivo_path: string | null;
  arquivo_nome: string | null;
  arquivo_tamanho: number | null;
  publicado: boolean;
  created_at: string | null;
};

const ERROS: Record<string, string> = {
  sem_permissao: "Você não tem permissão para gerir formações desta paróquia.",
  evento_futuro: "A formação ainda não aconteceu.",
  presencas_pendentes: "Ainda há membros sem presença ou falta marcada.",
  evento_nao_encontrado: "Formação não encontrada.",
  texto_muito_longo: "Texto muito longo (máximo 20.000 caracteres).",
};

function erroRpc(
  data: { success?: boolean; error?: string; pendentes?: number } | null,
): string | null {
  if (!data || data.success) return null;
  const base = ERROS[data.error ?? ""] ?? data.error ?? "Erro inesperado.";
  return data.error === "presencas_pendentes"
    ? `${base} (${data.pendentes})`
    : base;
}

export function useFormacaoDetalhe(eventoId: string | undefined) {
  return useQuery<FormacaoDetalhe | null>({
    queryKey: ["formacao-detalhe", eventoId],
    enabled: !!eventoId,
    queryFn: async () => {
      const { data, error } = await anyDb
        .from("formacoes_eventos")
        .select(
          "id, paroquia_id, titulo, tipo, data_inicio, local, descricao, responsaveis_nomes, conteudo_aplicado, conteudo_aplicado_em, presenca_confirmada_em, presenca_confirmada_por",
        )
        .eq("id", eventoId)
        .single();
      if (error) throw error;
      let nome: string | null = null;
      if (data.presenca_confirmada_por) {
        const { data: p } = await anyDb
          .from("profiles")
          .select("nome_completo")
          .eq("id", data.presenca_confirmada_por)
          .maybeSingle();
        nome = p?.nome_completo ?? null;
      }
      return { ...data, confirmada_por_nome: nome } as FormacaoDetalhe;
    },
  });
}

export function useMateriaisFormacao(eventoId: string | undefined) {
  return useQuery<MaterialFormacao[]>({
    queryKey: ["formacao-materiais", eventoId],
    enabled: !!eventoId,
    queryFn: async () => {
      const { data, error } = await anyDb
        .from("formacoes_materiais")
        .select(
          "id, titulo, tipo, descricao, url, arquivo_path, arquivo_nome, arquivo_tamanho, publicado, created_at",
        )
        .eq("evento_id", eventoId)
        .order("ordem")
        .order("created_at");
      if (error) throw error;
      return (data ?? []) as MaterialFormacao[];
    },
  });
}

export async function abrirArquivoFormacao(path: string) {
  const { data, error } = await supabase.storage
    .from(FORMACOES_BUCKET)
    .createSignedUrl(path, 60 * 10);
  if (error || !data?.signedUrl) {
    toast.error("Não foi possível abrir o arquivo.");
    return;
  }
  window.open(data.signedUrl, "_blank", "noopener,noreferrer");
}

function tamanhoLegivel(b: number | null) {
  if (!b) return "";
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

// ── Confirmação da lista de presença ─────────────────────────────────────────

export function ConfirmarListaPresenca({
  evento,
  pendentes,
  onChange,
}: {
  evento: FormacaoDetalhe;
  pendentes: number;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const futura =
    evento.data_inicio.slice(0, 10) > format(new Date(), "yyyy-MM-dd");
  const confirmada = !!evento.presenca_confirmada_em;

  async function run(
    fn: "formacao_confirmar_presenca" | "formacao_reabrir_presenca",
  ) {
    setBusy(true);
    try {
      const { data, error } = await anyDb.rpc(fn, { p_evento_id: evento.id });
      if (error) throw error;
      const msg = erroRpc(data);
      if (msg) {
        toast.error(msg);
        return;
      }
      toast.success(
        fn === "formacao_confirmar_presenca"
          ? "Lista de presença confirmada."
          : "Lista reaberta para edição.",
      );
      onChange();
    } catch (e) {
      toast.error(supabaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function marcarRestantesAusentes() {
    setBusy(true);
    try {
      const { error } = await anyDb
        .from("presencas_eventos")
        .update({ presente: false })
        .eq("evento_id", evento.id)
        .is("presente", null);
      if (error) throw error;
      onChange();
    } catch (e) {
      toast.error(supabaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (confirmada) {
    return (
      <div className="rounded-xl border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 p-3 flex items-start gap-2">
        <Lock className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0 text-xs">
          <p className="font-medium text-emerald-700 dark:text-emerald-400">
            Lista de presença confirmada
          </p>
          <p className="text-muted-foreground">
            {evento.confirmada_por_nome
              ? `Por ${evento.confirmada_por_nome} · `
              : ""}
            {format(
              parseISO(evento.presenca_confirmada_em!),
              "dd/MM/yyyy HH:mm",
            )}
            . Os membros não podem mais alterar a própria presença.
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 text-xs shrink-0"
          disabled={busy}
          onClick={() => run("formacao_reabrir_presenca")}
        >
          {busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <LockOpen className="h-3 w-3 mr-1" />
          )}
          Reabrir
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-dashed border-border p-3 space-y-2">
      <p className="text-xs text-muted-foreground">
        {futura
          ? "Depois da formação, marque presente/ausente de cada membro e confirme a lista. Só quem estiver presente numa lista confirmada conta como tendo participado da formação."
          : pendentes > 0
            ? `Marque presente ou ausente para todos (${pendentes} sem marcação) e confirme a lista.`
            : "Tudo marcado. Confirme a lista para registrar oficialmente quem esteve presente."}
      </p>
      {!futura && pendentes > 0 && (
        <Button
          size="sm"
          variant="outline"
          className="rounded-xl h-8 text-xs w-full"
          disabled={busy}
          onClick={marcarRestantesAusentes}
        >
          <XCircle className="h-3.5 w-3.5 mr-1" />
          Marcar os {pendentes} sem marcação como ausentes
        </Button>
      )}
      <Button
        size="sm"
        className="rounded-xl h-8 text-xs w-full"
        disabled={busy || futura || pendentes > 0}
        onClick={() => run("formacao_confirmar_presenca")}
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
        )}
        Confirmar lista de presença
      </Button>
    </div>
  );
}

// ── O que foi aplicado + materiais ───────────────────────────────────────────

export function MateriaisFormacao({
  evento,
  onChange,
}: {
  evento: FormacaoDetalhe;
  onChange: () => void;
}) {
  const qc = useQueryClient();
  const {
    data: materiais = [],
    isLoading,
    refetch,
  } = useMateriaisFormacao(evento.id);

  const [conteudo, setConteudo] = useState(evento.conteudo_aplicado ?? "");
  const [salvandoConteudo, setSalvandoConteudo] = useState(false);
  useEffect(() => {
    setConteudo(evento.conteudo_aplicado ?? "");
  }, [evento.id, evento.conteudo_aplicado]);

  const [enviando, setEnviando] = useState(false);
  const [linkTitulo, setLinkTitulo] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [publicarMembros, setPublicarMembros] = useState(true);

  async function salvarConteudo() {
    setSalvandoConteudo(true);
    try {
      const { data, error } = await anyDb.rpc(
        "formacao_salvar_conteudo_aplicado",
        {
          p_evento_id: evento.id,
          p_conteudo: conteudo,
        },
      );
      if (error) throw error;
      const msg = erroRpc(data);
      if (msg) {
        toast.error(msg);
        return;
      }
      toast.success("Registro do que foi aplicado salvo.");
      onChange();
    } catch (e) {
      toast.error(supabaseErrorMessage(e));
    } finally {
      setSalvandoConteudo(false);
    }
  }

  function invalidar() {
    refetch();
    qc.invalidateQueries({ queryKey: ["portal-materiais-eventos"] });
  }

  async function enviarArquivos(files: FileList | null) {
    if (!files || files.length === 0) return;
    setEnviando(true);
    let ok = 0;
    try {
      for (const file of Array.from(files)) {
        if (file.size > MAX_BYTES) {
          toast.error(`${file.name}: maior que 20 MB.`);
          continue;
        }
        const limpo = file.name
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .replace(/[^a-zA-Z0-9._-]+/g, "_")
          .slice(-80);
        const path = `${evento.paroquia_id}/${evento.id}/${crypto.randomUUID()}-${limpo}`;
        const { error: upErr } = await supabase.storage
          .from(FORMACOES_BUCKET)
          .upload(path, file, {
            contentType: file.type || undefined,
            upsert: false,
          });
        if (upErr) {
          toast.error(`${file.name}: ${upErr.message}`);
          continue;
        }
        const { error } = await anyDb.from("formacoes_materiais").insert({
          paroquia_id: evento.paroquia_id,
          evento_id: evento.id,
          titulo: file.name.replace(/\.[^.]+$/, ""),
          tipo: "arquivo",
          arquivo_path: path,
          arquivo_nome: file.name,
          arquivo_mime: file.type || null,
          arquivo_tamanho: file.size,
          publicado: publicarMembros,
          ordem: materiais.length + ok,
        });
        if (error) {
          await supabase.storage.from(FORMACOES_BUCKET).remove([path]);
          toast.error(`${file.name}: ${supabaseErrorMessage(error)}`);
          continue;
        }
        ok++;
      }
      if (ok > 0) toast.success(`${ok} arquivo(s) anexado(s).`);
    } finally {
      setEnviando(false);
      invalidar();
    }
  }

  async function adicionarLink() {
    let url = linkUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const { error } = await anyDb.from("formacoes_materiais").insert({
      paroquia_id: evento.paroquia_id,
      evento_id: evento.id,
      titulo: linkTitulo.trim() || url,
      tipo: "link",
      url,
      publicado: publicarMembros,
      ordem: materiais.length,
    });
    if (error) {
      toast.error(supabaseErrorMessage(error));
      return;
    }
    setLinkTitulo("");
    setLinkUrl("");
    toast.success("Link adicionado.");
    invalidar();
  }

  async function alternarPublicado(m: MaterialFormacao) {
    const { error } = await anyDb
      .from("formacoes_materiais")
      .update({ publicado: !m.publicado })
      .eq("id", m.id);
    if (error) {
      toast.error(supabaseErrorMessage(error));
      return;
    }
    invalidar();
  }

  async function remover(m: MaterialFormacao) {
    const { error } = await anyDb
      .from("formacoes_materiais")
      .delete()
      .eq("id", m.id);
    if (error) {
      toast.error(supabaseErrorMessage(error));
      return;
    }
    if (m.arquivo_path)
      await supabase.storage.from(FORMACOES_BUCKET).remove([m.arquivo_path]);
    toast.success("Material removido.");
    invalidar();
  }

  return (
    <div className="space-y-5">
      {/* O que foi aplicado */}
      <div className="space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          O que foi aplicado
        </p>
        <Textarea
          rows={6}
          value={conteudo}
          onChange={(e) => setConteudo(e.target.value)}
          placeholder="Temas trabalhados, orientações dadas, combinados, próximos passos…"
          className="text-sm"
        />
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] text-muted-foreground">
            {evento.conteudo_aplicado_em
              ? `Salvo em ${format(parseISO(evento.conteudo_aplicado_em), "dd/MM/yyyy HH:mm")}. Aparece para os membros no portal e no relatório.`
              : "Aparece para os membros no portal e no relatório."}
          </p>
          <Button
            size="sm"
            className="h-7 text-xs rounded-lg shrink-0"
            disabled={
              salvandoConteudo || conteudo === (evento.conteudo_aplicado ?? "")
            }
            onClick={salvarConteudo}
          >
            {salvandoConteudo && (
              <Loader2 className="h-3 w-3 animate-spin mr-1" />
            )}
            Salvar
          </Button>
        </div>
      </div>

      {/* Materiais de apoio */}
      <div className="space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          Materiais de apoio
        </p>

        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
          <input
            type="checkbox"
            checked={publicarMembros}
            onChange={(e) => setPublicarMembros(e.target.checked)}
          />
          Mostrar os novos materiais aos membros no portal
        </label>

        <label
          className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-border p-3 text-xs cursor-pointer hover:bg-accent ${enviando ? "opacity-60 pointer-events-none" : ""}`}
        >
          {enviando ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Upload className="h-4 w-4" />
          )}
          {enviando
            ? "Enviando…"
            : "Anexar arquivos (PDF, slides, imagens, áudio… até 20 MB)"}
          <input
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              enviarArquivos(e.target.files);
              e.target.value = "";
            }}
          />
        </label>

        <div className="flex gap-1.5">
          <Input
            className="h-8 text-xs rounded-lg"
            placeholder="Título do link"
            value={linkTitulo}
            onChange={(e) => setLinkTitulo(e.target.value)}
          />
          <Input
            className="h-8 text-xs rounded-lg"
            placeholder="https://…"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-8 rounded-lg shrink-0"
            disabled={!linkUrl.trim()}
            onClick={adicionarLink}
          >
            <Link2 className="h-3.5 w-3.5" />
          </Button>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : materiais.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-3">
            Nenhum material anexado.
          </p>
        ) : (
          <div className="space-y-1.5">
            {materiais.map((m) => (
              <div
                key={m.id}
                className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2"
              >
                {m.arquivo_path ? (
                  <Paperclip className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                ) : m.url ? (
                  <Link2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate">{m.titulo}</p>
                  <p className="text-[10px] text-muted-foreground truncate">
                    {m.arquivo_nome
                      ? `${m.arquivo_nome}${m.arquivo_tamanho ? ` · ${tamanhoLegivel(m.arquivo_tamanho)}` : ""}`
                      : m.url}
                    {!m.publicado && " · só coordenação"}
                  </p>
                </div>
                {(m.arquivo_path || m.url) && (
                  <button
                    title="Abrir"
                    className="h-6 w-6 rounded-md flex items-center justify-center hover:bg-accent text-muted-foreground"
                    onClick={() =>
                      m.arquivo_path
                        ? abrirArquivoFormacao(m.arquivo_path)
                        : window.open(m.url!, "_blank", "noopener,noreferrer")
                    }
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  title={
                    m.publicado
                      ? "Visível aos membros (clique para ocultar)"
                      : "Oculto dos membros (clique para mostrar)"
                  }
                  className="h-6 w-6 rounded-md flex items-center justify-center hover:bg-accent text-muted-foreground"
                  onClick={() => alternarPublicado(m)}
                >
                  {m.publicado ? (
                    <Eye className="h-3.5 w-3.5" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  title="Remover"
                  className="h-6 w-6 rounded-md flex items-center justify-center hover:bg-red-100 dark:hover:bg-red-950/40 text-red-500"
                  onClick={() => remover(m)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Relatório de presença ────────────────────────────────────────────────────

export type PessoaPresenca = {
  membro_id: string;
  nome: string;
  presente: boolean | null;
  justificativa: string | null;
};

export function RelatorioPresencaFormacao({
  evento,
  pessoas,
  paroquiaNome,
}: {
  evento: FormacaoDetalhe;
  pessoas: PessoaPresenca[];
  paroquiaNome: string;
}) {
  const { data: materiais = [] } = useMateriaisFormacao(evento.id);
  const [gerando, setGerando] = useState<null | "baixar" | "compartilhar">(
    null,
  );
  const [avisando, setAvisando] = useState(false);

  const presentes = pessoas.filter((p) => p.presente === true);

  function montar(): RelatorioFormacao {
    return {
      paroquiaNome,
      titulo: evento.titulo,
      data_inicio: evento.data_inicio,
      local: evento.local,
      responsaveis: evento.responsaveis_nomes,
      descricao: evento.descricao,
      conteudoAplicado: evento.conteudo_aplicado,
      confirmadaEm: evento.presenca_confirmada_em,
      confirmadaPorNome: evento.confirmada_por_nome,
      pessoas: pessoas.map((p) => ({
        nome: p.nome,
        presente: p.presente,
        justificativa: p.justificativa,
      })),
      materiais: materiais
        .filter((m) => m.publicado)
        .map((m) => ({
          titulo: m.titulo,
          tipo: m.tipo,
          url: m.url,
          arquivo_nome: m.arquivo_nome,
        })),
    };
  }

  async function baixar() {
    setGerando("baixar");
    try {
      const r = montar();
      const blob = await gerarRelatorioFormacaoPDF(r);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = nomeArquivoRelatorio(r);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      toast.error(supabaseErrorMessage(e));
    } finally {
      setGerando(null);
    }
  }

  async function compartilhar() {
    setGerando("compartilhar");
    try {
      const r = montar();
      const blob = await gerarRelatorioFormacaoPDF(r);
      const file = new File([blob], nomeArquivoRelatorio(r), {
        type: "application/pdf",
      });
      const nav = navigator as Navigator & {
        canShare?: (d: ShareData) => boolean;
      };
      if (nav.share && nav.canShare?.({ files: [file] })) {
        await nav.share({
          files: [file],
          title: `Presença — ${r.titulo}`,
          text: `Relatório de presença: ${r.titulo}`,
        });
      } else {
        toast.info(
          "Este aparelho não compartilha arquivos direto. O PDF foi baixado: anexe-o no WhatsApp ou e-mail.",
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) {
      if ((e as Error)?.name !== "AbortError")
        toast.error(supabaseErrorMessage(e));
    } finally {
      setGerando(null);
    }
  }

  async function copiarTexto() {
    try {
      await navigator.clipboard.writeText(textoResumoRelatorio(montar()));
      toast.success("Resumo copiado. Cole no WhatsApp.");
    } catch {
      toast.error("Não foi possível copiar.");
    }
  }

  async function avisarPresentes() {
    if (presentes.length === 0) return;
    setAvisando(true);
    try {
      const temMateriais = materiais.some((m) => m.publicado);
      const notifs = presentes.map((p) => ({
        paroquia_id: evento.paroquia_id,
        destinatario_id: p.membro_id,
        titulo: `📘 ${evento.titulo}`,
        mensagem: `Obrigado pela presença na formação de ${format(parseISO(evento.data_inicio.slice(0, 10)), "dd/MM")}. ${
          evento.conteudo_aplicado || temMateriais
            ? "O resumo e os materiais estão disponíveis no portal, em Eventos."
            : "Sua presença foi registrada."
        }`,
        tipo: "aviso",
        lida: false,
        apenas_admin: false,
        link_referencia: "/portal-membro/eventos",
      }));
      const { error } = await anyDb.from("notificacoes").insert(notifs);
      if (error) throw error;
      toast.success(
        `Aviso enviado no portal para ${presentes.length} membro(s).`,
      );
    } catch (e) {
      toast.error(supabaseErrorMessage(e));
    } finally {
      setAvisando(false);
    }
  }

  return (
    <div className="space-y-4">
      {!evento.presenca_confirmada_em && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300">
          A lista ainda não foi confirmada. O relatório sai marcado como "não
          confirmada" até você confirmar na aba Presença.
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-blue-50 dark:bg-blue-950/30 text-blue-600 py-2">
          <p className="text-lg font-bold tabular-nums">{presentes.length}</p>
          <p className="text-[10px]">presentes</p>
        </div>
        <div className="rounded-xl bg-red-50 dark:bg-red-950/30 text-red-600 py-2">
          <p className="text-lg font-bold tabular-nums">
            {pessoas.filter((p) => p.presente === false).length}
          </p>
          <p className="text-[10px]">ausentes</p>
        </div>
        <div className="rounded-xl bg-muted text-muted-foreground py-2">
          <p className="text-lg font-bold tabular-nums">
            {pessoas.filter((p) => p.presente === null).length}
          </p>
          <p className="text-[10px]">sem registro</p>
        </div>
      </div>

      <div className="space-y-2">
        <Button
          className="w-full rounded-xl h-9 text-sm"
          disabled={!!gerando || pessoas.length === 0}
          onClick={compartilhar}
        >
          {gerando === "compartilhar" ? (
            <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
          ) : (
            <Share2 className="h-4 w-4 mr-1.5" />
          )}
          Compartilhar PDF (WhatsApp, e-mail…)
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            className="rounded-xl h-9 text-xs"
            disabled={!!gerando || pessoas.length === 0}
            onClick={baixar}
          >
            {gerando === "baixar" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
            ) : (
              <FileDown className="h-3.5 w-3.5 mr-1" />
            )}
            Baixar PDF
          </Button>
          <Button
            variant="outline"
            className="rounded-xl h-9 text-xs"
            disabled={pessoas.length === 0}
            onClick={copiarTexto}
          >
            <Copy className="h-3.5 w-3.5 mr-1" /> Copiar resumo
          </Button>
        </div>
        <Button
          variant="outline"
          className="w-full rounded-xl h-9 text-xs"
          disabled={avisando || presentes.length === 0}
          onClick={avisarPresentes}
        >
          {avisando ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
          ) : (
            <Send className="h-3.5 w-3.5 mr-1" />
          )}
          Avisar os {presentes.length} presentes no portal
        </Button>
      </div>
      <p className="text-[10px] text-muted-foreground">
        O PDF traz data, local, tema, o que foi aplicado, os materiais visíveis
        aos membros e a lista de presença com as justificativas de falta.
      </p>
    </div>
  );
}
