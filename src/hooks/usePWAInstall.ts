import { useEffect, useState } from "react";
import {
  limparPromptInstalacao,
  obterPromptInstalacao,
  observarPromptInstalacao,
} from "@/lib/pwa-instalacao";

export function usePWAInstall() {
  const [canInstall, setCanInstall] = useState(() => !!obterPromptInstalacao());

  useEffect(() => {
    const sync = () => {
      const instalado = window.matchMedia("(display-mode: standalone)").matches;
      setCanInstall(!instalado && !!obterPromptInstalacao());
    };
    sync();
    return observarPromptInstalacao(sync);
  }, []);

  const install = async () => {
    const prompt = obterPromptInstalacao();
    if (!prompt) return;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === "accepted") {
      limparPromptInstalacao();
      setCanInstall(false);
    }
  };

  const dismiss = () => {
    limparPromptInstalacao();
    setCanInstall(false);
  };

  return { canInstall, install, dismiss };
}
