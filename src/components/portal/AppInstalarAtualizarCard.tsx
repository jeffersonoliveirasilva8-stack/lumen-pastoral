import { useState } from "react";
import { Download, RefreshCw, Smartphone, Share, MoreVertical, X, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePWAInstall, isAppInstalado } from "@/hooks/usePWAInstall";
import { useAppVersion, atualizarApp } from "@/hooks/useAppVersion";

const DISPENSA_KEY = "lumen-instalar-dispensado-em";
const DISPENSA_DIAS = 14;

function dispensadoRecentemente(): boolean {
  try {
    const v = localStorage.getItem(DISPENSA_KEY);
    return !!v && Date.now() - Number(v) < DISPENSA_DIAS * 86_400_000;
  } catch {
    return false;
  }
}

function plataforma(): "ios" | "android" | "outro" {
  if (typeof navigator === "undefined") return "outro";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "outro";
}

/**
 * Home do membro: baixar o app (quem ainda não instalou) e atualizar o app
 * (quem já instalou). Quando há versão nova publicada, o aviso aparece para
 * todos, instalado ou não.
 */
export function AppInstalarAtualizarCard() {
  const { canInstall, install } = usePWAInstall();
  const { temVersaoNova, verificando, verificar } = useAppVersion();
  const [instalado] = useState(isAppInstalado);
  const [dispensado, setDispensado] = useState(dispensadoRecentemente);
  const [atualizando, setAtualizando] = useState(false);
  const [mostrarPassos, setMostrarPassos] = useState(false);
  const [semNovidade, setSemNovidade] = useState(false);
  const so = plataforma();

  async function onAtualizar() {
    setAtualizando(true);
    await atualizarApp();
  }

  async function onVerificar() {
    setSemNovidade(false);
    const v = await verificar();
    // Sem /version.json (ex.: dev) ou já na última versão → avisa e recarrega mesmo assim se pedido
    if (!v) { await onAtualizar(); return; }
    setSemNovidade(true);
  }

  // 1) Versão nova publicada: aviso em destaque, para todos
  if (temVersaoNova) {
    return (
      <div className="flex items-center gap-4 rounded-2xl border border-primary/40 bg-primary/5 p-4 shadow-sm">
        <div className="h-11 w-11 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
          <RefreshCw className="h-6 w-6" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-medium text-sm">Nova versão do app disponível</p>
          <p className="text-xs text-muted-foreground mt-0.5">Atualize para ver as novidades e evitar erros.</p>
        </div>
        <Button size="sm" onClick={onAtualizar} disabled={atualizando} className="shrink-0">
          {atualizando ? <Loader2 className="h-4 w-4 animate-spin" /> : "Atualizar"}
        </Button>
      </div>
    );
  }

  // 2) Já instalado: linha discreta para atualizar quando quiser
  if (instalado) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
        <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
        <p className="flex-1 min-w-0 text-xs text-muted-foreground">
          {semNovidade ? "Você já está na versão mais recente." : "App instalado no seu celular."}
        </p>
        <Button
          size="sm" variant="outline" className="h-8 text-xs gap-1.5 shrink-0"
          onClick={semNovidade ? onAtualizar : onVerificar}
          disabled={verificando || atualizando}
        >
          {verificando || atualizando
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
            : <RefreshCw className="h-3.5 w-3.5" />}
          {semNovidade ? "Recarregar" : "Atualizar app"}
        </Button>
      </div>
    );
  }

  // 3) Não instalado: convite para baixar (pode ser dispensado por 14 dias)
  if (dispensado) return null;

  return (
    <div className="relative rounded-2xl border border-border bg-gradient-to-br from-slate-50 to-sky-50 dark:from-slate-900/60 dark:to-sky-950/30 p-4 shadow-sm">
      <button
        type="button"
        aria-label="Agora não"
        onClick={() => { try { localStorage.setItem(DISPENSA_KEY, String(Date.now())); } catch { /* ignora */ } setDispensado(true); }}
        className="absolute right-2 top-2 p-1.5 rounded-lg text-muted-foreground/60 hover:text-foreground hover:bg-muted"
      >
        <X className="h-4 w-4" />
      </button>

      <div className="flex items-center gap-4 pr-6">
        <div className="h-11 w-11 rounded-xl bg-sky-500/15 text-sky-600 flex items-center justify-center shrink-0">
          <Smartphone className="h-6 w-6" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-medium text-sm">Baixe o app Lumen no seu celular</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Abra direto da tela inicial e receba os avisos de escala.
          </p>
        </div>
      </div>

      <div className="mt-3">
        {canInstall ? (
          <Button size="sm" className="w-full gap-2" onClick={install}>
            <Download className="h-4 w-4" /> Baixar o app
          </Button>
        ) : (
          <Button size="sm" variant="outline" className="w-full gap-2" onClick={() => setMostrarPassos((v) => !v)}>
            <Download className="h-4 w-4" /> Como baixar o app
          </Button>
        )}
      </div>

      {!canInstall && mostrarPassos && (
        <ol className="mt-3 space-y-1.5 text-xs text-muted-foreground list-decimal pl-5">
          {so === "ios" ? (
            <>
              <li>Abra este site no <strong>Safari</strong>.</li>
              <li>Toque em <Share className="inline h-3.5 w-3.5 -mt-0.5" /> <strong>Compartilhar</strong>, na barra de baixo.</li>
              <li>Escolha <strong>Adicionar à Tela de Início</strong> e toque em <strong>Adicionar</strong>.</li>
            </>
          ) : (
            <>
              <li>Abra este site no <strong>Chrome</strong>.</li>
              <li>Toque em <MoreVertical className="inline h-3.5 w-3.5 -mt-0.5" /> (menu, no canto de cima).</li>
              <li>Escolha <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.</li>
            </>
          )}
        </ol>
      )}
    </div>
  );
}
