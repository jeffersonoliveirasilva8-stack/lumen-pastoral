// @vitest-environment node
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vitest
import { describe, it, expect } from "vitest";
import { detectarAmbiente } from "./pwa-instalacao";

const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID_WEBVIEW =
  "Mozilla/5.0 (Linux; Android 14; SM-S911B; wv) AppleWebKit/537.36 Version/4.0 Chrome/126.0 Mobile Safari/537.36";
const IPHONE_WHATSAPP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/24.10";

describe("detectarAmbiente", () => {
  it("Android no Chrome", () => {
    expect(detectarAmbiente(ANDROID_CHROME, false)).toEqual({
      instalado: false,
      ios: false,
      android: true,
      navegadorEmbutido: false,
    });
  });
  it("iPhone no Safari", () => {
    expect(detectarAmbiente(IPHONE_SAFARI, false)).toEqual({
      instalado: false,
      ios: true,
      android: false,
      navegadorEmbutido: false,
    });
  });
  it("navegador embutido (WebView e WhatsApp)", () => {
    expect(detectarAmbiente(ANDROID_WEBVIEW, false).navegadorEmbutido).toBe(
      true,
    );
    expect(detectarAmbiente(IPHONE_WHATSAPP, false).navegadorEmbutido).toBe(
      true,
    );
  });
  it("app instalado (standalone)", () => {
    expect(detectarAmbiente(ANDROID_CHROME, true).instalado).toBe(true);
  });
});
