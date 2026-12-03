import { useCallback, useEffect, useState } from "react";

declare const __APP_VERSION__: string;

/** Versão deste app (injetada no build). "dev" em desenvolvimento. */
export const APP_VERSION: string = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";

const INTERVALO_MS = 30 * 60 * 1000; // confere de novo a cada 30 min

async function buscarVersaoPublicada(): Promise<string | null> {
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { version?: string };
    return typeof j.version === "string" ? j.version : null;
  } catch {
    return null;
  }
}

/**
 * Compara a versão em execução com a publicada (/version.json).
 * Confere ao abrir, quando o app volta para a frente e a cada 30 min.
 */
export function useAppVersion() {
  const [versaoPublicada, setVersaoPublicada] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);

  const verificar = useCallback(async () => {
    if (APP_VERSION === "dev") return null;
    setVerificando(true);
    const v = await buscarVersaoPublicada();
    setVerificando(false);
    if (v) setVersaoPublicada(v);
    return v;
  }, []);

  useEffect(() => {
    void verificar();
    const aoVoltar = () => { if (document.visibilityState === "visible") void verificar(); };
    document.addEventListener("visibilitychange", aoVoltar);
    const t = window.setInterval(() => void verificar(), INTERVALO_MS);
    return () => {
      document.removeEventListener("visibilitychange", aoVoltar);
      window.clearInterval(t);
    };
  }, [verificar]);

  const temVersaoNova = !!versaoPublicada && APP_VERSION !== "dev" && versaoPublicada !== APP_VERSION;

  return { versaoAtual: APP_VERSION, versaoPublicada, temVersaoNova, verificando, verificar };
}

/**
 * Atualiza o app: pede ao service worker para buscar a versão nova, aplica
 * um SW novo se estiver esperando, limpa o cache de arquivos e recarrega.
 */
export async function atualizarApp(): Promise<void> {
  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update().catch(() => {});
        reg.waiting?.postMessage("SKIP_WAITING");
      }
    }
    if ("caches" in window) {
      const chaves = await caches.keys();
      await Promise.all(chaves.filter((k) => k.startsWith("lumen-static-")).map((k) => caches.delete(k)));
    }
  } finally {
    window.location.reload();
  }
}
