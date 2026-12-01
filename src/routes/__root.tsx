import { useEffect, useMemo } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useNavigate,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";

import appCss from "../styles.css?url";
import { Toaster } from "@/components/ui/sonner";
import { supabase } from "@/integrations/supabase/client";
import { getPostLoginRoute } from "@/lib/auth-redirect";
import { AuthProvider } from "@/hooks/use-auth";

// Constante injetada pelo Vite em build-time (vite.config.ts → define)
// true = Vercel SPA, false = Cloudflare SSR
declare const __IS_SPA__: boolean;

// Caminho em que esta cópia do app foi carregada. Se um 404 acontece em outro
// caminho, foi numa navegação interna — e o app aberto pode ser uma versão
// antiga (PWA/aba aberta há dias, antes de a rota existir). Nesse caso
// recarregamos uma vez para buscar a versão nova antes de mostrar o 404.
const BOOT_PATH = typeof window !== "undefined" ? window.location.pathname : "";
const RELOAD_404_KEY = "lumen-404-reload";

function deveRecarregarNo404(): boolean {
  if (typeof window === "undefined") return false;
  const path = window.location.pathname;
  if (path === BOOT_PATH) return false; // carregado agora do servidor: 404 real
  try {
    const ultimo = JSON.parse(sessionStorage.getItem(RELOAD_404_KEY) ?? "null") as { path: string; at: number } | null;
    if (ultimo && ultimo.path === path && Date.now() - ultimo.at < 60_000) return false; // evita laço
    sessionStorage.setItem(RELOAD_404_KEY, JSON.stringify({ path, at: Date.now() }));
  } catch { /* sessionStorage indisponível: recarrega mesmo assim */ }
  return true;
}

function NotFoundComponent() {
  const recarregando = useMemo(() => deveRecarregarNo404(), []);
  useEffect(() => {
    if (recarregando) window.location.reload();
  }, [recarregando]);
  if (recarregando) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <p className="text-sm text-muted-foreground">Atualizando o aplicativo…</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium tracking-[0.2em] uppercase text-gold">Página não encontrada</p>
        <h1 className="mt-3 font-serif text-7xl text-foreground">404</h1>
        <p className="mt-4 text-sm text-muted-foreground">
          O recurso que você procura não está disponível ou foi movido.
        </p>
        <div className="mt-8">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90"
          >
            Voltar ao início
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-serif text-2xl text-foreground">Algo deu errado</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <div className="mt-6 flex justify-center gap-2">
          <button
            onClick={() => { router.invalidate(); reset(); }}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
          >Tentar novamente</button>
          <a href="/" className="rounded-md border border-input px-4 py-2 text-sm font-medium hover:bg-accent">Início</a>
        </div>
      </div>
    </div>
  );
}

const HEAD_META = {
  meta: [
    { charSet: "utf-8" },
    { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
    { title: "Lumen Pastoral — Gestão pastoral para paróquias" },
    { name: "description", content: "Plataforma SaaS para gestão litúrgica, escalas pastorais e coordenação de paróquias." },
    { property: "og:title", content: "Lumen Pastoral — Gestão pastoral para paróquias" },
    { property: "og:description", content: "Escalas inteligentes, multi-paróquia, totalmente em nuvem." },
    { property: "og:type", content: "website" },
  ],
  links: [
    { rel: "stylesheet", href: appCss },
  ],
};

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => HEAD_META,
  // shellComponent só é usado no build SSR (Cloudflare Workers).
  // No SPA (Vercel) ele renderizaria <html><head><body> dentro do <div id="root">,
  // o browser auto-corrigiria o HTML inválido e quebraria o virtual DOM do React.
  ...(__IS_SPA__ ? {} : { shellComponent: RootShell }),
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

// Usado apenas no build SSR — fornece o envelope HTML para Server-Side Rendering
function RootShell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <head><HeadContent /></head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function AuthSync() {
  const router = useRouter();
  const qc = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        // Roteamento inteligente: membro com conta pendente → primeiro-acesso
        //                         membro ativo ou admin     → reset-senha
        const { data: { user } } = await supabase.auth.getUser();
        let dest = "/reset-senha";
        if (user?.email) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { data: mem } = await (supabase as any)
            .from("membros")
            .select("conta_ativada")
            .ilike("email", user.email.trim())
            .eq("ativo", true)
            .maybeSingle();
          if (mem?.conta_ativada === false) dest = "/membro/primeiro-acesso";
          // mem === null: RLS bloqueou (usuário admin) ou membro não encontrado —
          // em qualquer caso, /reset-senha é o destino correto.
        }
        if (window.location.pathname !== dest) {
          navigate({ to: dest as any, replace: true });
        }
        return;
      }
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
        router.invalidate();
        qc.invalidateQueries();
      }
      // Safety net: se Supabase redirecionou para a landing page (porque o redirectTo
      // não estava na lista de URLs permitidas), detectar SIGNED_IN e redirecionar
      // para a rota correta conforme o perfil do usuário.
      if (event === "SIGNED_IN" && session?.user && window.location.pathname === "/") {
        console.info("[root AuthSync] SIGNED_IN na landing page — redirecionando", {
          user_id: session.user.id, email: session.user.email,
        });
        const route = await getPostLoginRoute(supabase);
        if (route) navigate({ to: route as any, replace: true });
      }
    });
    return () => subscription.unsubscribe();
  }, [router, qc, navigate]);
  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthSync />
        <Outlet />
        <Toaster richColors position="top-right" />
      </AuthProvider>
    </QueryClientProvider>
  );
}
