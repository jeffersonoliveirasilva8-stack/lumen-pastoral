import { useEffect, useState } from "react";
import {
  Download,
  RefreshCw,
  Smartphone,
  Share,
  MoreVertical,
  Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePWAInstall } from "@/hooks/usePWAInstall";
import { atualizarApp, detectarAmbiente } from "@/lib/pwa-instalacao";

/**
 * Cartão na Home do membro: instalar o app (Android com botão, iPhone e outros com
 * passo a passo) e atualizar o app para quem já instalou.
 */
export function AppPortalCard() {
  const { canInstall, install } = usePWAInstall();
  const [amb, setAmb] = useState(() => detectarAmbiente());
  const [passos, setPassos] = useState(false);
  const [atualizando, setAtualizando] = useState(false);

  useEffect(() => {
    setAmb(detectarAmbiente());
  }, [canInstall]);

  async function atualizar() {
    setAtualizando(true);
    await atualizarApp();
    // se a página não recarregar sozinha, libera o botão
    setTimeout(() => setAtualizando(false), 4000);
  }

  const botaoAtualizar = (
    <Button
      size="sm"
      variant="outline"
      className="h-8 text-xs gap-1.5"
      onClick={atualizar}
      disabled={atualizando}
    >
      <RefreshCw
        className={`h-3.5 w-3.5 ${atualizando ? "animate-spin" : ""}`}
      />
      {atualizando ? "Atualizando…" : "Atualizar o app"}
    </Button>
  );

  // App já instalado: só oferece atualizar
  if (amb.instalado) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-sm">
        <div className="h-10 w-10 rounded-xl bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0">
          <Check className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">App instalado</p>
          <p className="text-xs text-muted-foreground">
            Algo não abre ou parece antigo? Atualize.
          </p>
        </div>
        {botaoAtualizar}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <Smartphone className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">Tenha o Lumen no seu celular</p>
          <p className="text-xs text-muted-foreground">
            Abre mais rápido e recebe os avisos das escalas, como um aplicativo.
          </p>
        </div>
      </div>

      {amb.navegadorEmbutido ? (
        <p className="text-xs rounded-lg bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 p-2.5">
          Você abriu por dentro de outro aplicativo (WhatsApp, Instagram…). Para
          instalar, abra este endereço no{" "}
          <strong>{amb.ios ? "Safari" : "Chrome"}</strong>: toque nos três
          pontinhos e em “Abrir no navegador”.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {canInstall ? (
            <Button size="sm" className="h-8 text-xs gap-1.5" onClick={install}>
              <Download className="h-3.5 w-3.5" /> Instalar o app
            </Button>
          ) : (
            <Button
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => setPassos((v) => !v)}
            >
              <Download className="h-3.5 w-3.5" /> Como instalar
            </Button>
          )}
          {botaoAtualizar}
        </div>
      )}

      {passos && !canInstall && !amb.navegadorEmbutido && (
        <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal pl-4">
          {amb.ios ? (
            <>
              <li>
                No <strong>Safari</strong>, toque em{" "}
                <Share className="inline h-3.5 w-3.5 -mt-0.5" />{" "}
                <strong>Compartilhar</strong>.
              </li>
              <li>
                Escolha <strong>Adicionar à Tela de Início</strong>.
              </li>
              <li>
                Toque em <strong>Adicionar</strong>. O ícone do Lumen aparece na
                tela.
              </li>
            </>
          ) : (
            <>
              <li>
                No <strong>Chrome</strong>, toque nos três pontinhos{" "}
                <MoreVertical className="inline h-3.5 w-3.5 -mt-0.5" /> no
                canto.
              </li>
              <li>
                Escolha <strong>Instalar app</strong> (ou{" "}
                <strong>Adicionar à tela inicial</strong>).
              </li>
              <li>Confirme. O ícone do Lumen aparece na tela.</li>
            </>
          )}
        </ol>
      )}

      {!amb.navegadorEmbutido && (
        <p className="text-[11px] text-muted-foreground">
          Já instalou e algo não abre direito? Toque em{" "}
          <strong>Atualizar o app</strong>.
        </p>
      )}
    </div>
  );
}
