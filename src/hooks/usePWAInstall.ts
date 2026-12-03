import { useEffect, useRef, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type JanelaComPrompt = Window & { __lumenInstallPrompt?: BeforeInstallPromptEvent };

/** true quando o app está rodando instalado (ícone na tela inicial). */
export function isAppInstalado(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // iOS Safari
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function usePWAInstall() {
  const deferredPrompt = useRef<BeforeInstallPromptEvent | null>(null);
  const [canInstall, setCanInstall] = useState(false);

  useEffect(() => {
    const w = window as JanelaComPrompt;
    const pegar = () => {
      if (w.__lumenInstallPrompt && !isAppInstalado()) {
        deferredPrompt.current = w.__lumenInstallPrompt;
        setCanInstall(true);
      }
    };
    // O convite pode ter chegado antes desta tela montar (capturado em main.tsx)
    pegar();
    const handler = (e: Event) => {
      e.preventDefault();
      w.__lumenInstallPrompt = e as BeforeInstallPromptEvent;
      pegar();
    };
    const instalado = () => { deferredPrompt.current = null; w.__lumenInstallPrompt = undefined; setCanInstall(false); };
    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("lumen-install-disponivel", pegar);
    window.addEventListener("appinstalled", instalado);
    return () => {
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("lumen-install-disponivel", pegar);
      window.removeEventListener("appinstalled", instalado);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt.current) return;
    await deferredPrompt.current.prompt();
    const { outcome } = await deferredPrompt.current.userChoice;
    if (outcome === "accepted") {
      deferredPrompt.current = null;
      (window as JanelaComPrompt).__lumenInstallPrompt = undefined;
      setCanInstall(false);
    }
  };

  const dismiss = () => {
    deferredPrompt.current = null;
    setCanInstall(false);
  };

  return { canInstall, install, dismiss };
}
