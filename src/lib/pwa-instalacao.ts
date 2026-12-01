/**
 * Instalação/atualização do app (PWA) — utilitários compartilhados.
 *
 * O evento `beforeinstallprompt` dispara cedo, antes de qualquer tela montar.
 * Por isso ele é capturado aqui (importado em main.tsx) e as telas só leem.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let promptGuardado: BeforeInstallPromptEvent | null = null;
const ouvintes = new Set<() => void>();
const avisar = () => ouvintes.forEach((fn) => fn());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    promptGuardado = e as BeforeInstallPromptEvent;
    avisar();
  });
  window.addEventListener("appinstalled", () => {
    promptGuardado = null;
    avisar();
  });
}

export function obterPromptInstalacao() {
  return promptGuardado;
}

export function limparPromptInstalacao() {
  promptGuardado = null;
  avisar();
}

export function observarPromptInstalacao(fn: () => void) {
  ouvintes.add(fn);
  return () => {
    ouvintes.delete(fn);
  };
}

export type AmbienteApp = {
  /** App já aberto como aplicativo instalado (sem barra do navegador). */
  instalado: boolean;
  ios: boolean;
  android: boolean;
  /** Navegador embutido (WhatsApp, Instagram, Facebook…): não instala nem atualiza o app. */
  navegadorEmbutido: boolean;
};

export function detectarAmbiente(
  ua: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
  standalone: boolean = typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true),
): AmbienteApp {
  return {
    instalado: standalone,
    ios: /iphone|ipad|ipod/i.test(ua),
    android: /android/i.test(ua),
    navegadorEmbutido:
      /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger|; wv\)/i.test(ua),
  };
}

/**
 * Busca versão nova do app. Se há service worker novo esperando, ativa e a página
 * recarrega sozinha (usePWAUpdate). Senão limpa os arquivos guardados e recarrega,
 * o que traz o código mais recente sem desconectar o membro.
 */
export async function atualizarApp(): Promise<"aplicando" | "recarregando"> {
  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update().catch(() => {});
        if (reg.waiting) {
          reg.waiting.postMessage("SKIP_WAITING");
          return "aplicando";
        }
      }
    }
    if ("caches" in window) {
      const chaves = await caches.keys();
      await Promise.all(
        chaves
          .filter((k) => k.startsWith("lumen-static-"))
          .map((k) => caches.delete(k)),
      );
    }
  } catch {
    /* segue para o recarregamento */
  }
  window.location.reload();
  return "recarregando";
}
