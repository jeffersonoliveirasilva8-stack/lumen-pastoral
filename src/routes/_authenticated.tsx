import { createFileRoute, Outlet, useNavigate, Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TrialBanner } from "@/components/billing/TrialBanner";
import { PWABanners } from "@/components/PWABanners";
import { GlobalSearch } from "@/components/GlobalSearch";
import { format } from "date-fns";
import {
  Loader2, LogOut, LayoutDashboard, Settings, Calendar, Users,
  Flame, BookOpen, Bell, UserCircle, Church, Leaf, MessageSquare,
  PanelLeftClose, PanelLeftOpen, X, Trophy, HelpCircle,
  ArrowLeftRight, AlertCircle, CheckCircle2, Shield, ClipboardList,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { PageTransition } from "@/components/ui/page-transition";
import { PageTabsProvider, usePageTabs } from "@/contexts/page-tabs";
import { ModuleTabBar } from "@/components/ui/module-tab-bar";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;
import { getLiturgicalDays } from "@/lib/liturgical-calendar";
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";

const LITURGICAL_COLOR_HEX: Record<string, string> = {
  branco: "#d1d5db", roxo: "#9333ea", vermelho: "#dc2626",
  verde: "#16a34a", preto: "#374151", dourado: "#f59e0b", rosa: "#ec4899",
};

const LITURGICAL_COLOR_LABEL: Record<string, string> = {
  branco: "Branco", roxo: "Roxo", verde: "Verde",
  vermelho: "Vermelho", rosa: "Rosa", preto: "Preto", dourado: "Dourado",
};

const LITURGICAL_SEASON_LABEL: Record<string, string> = {
  advento: "Advento", natal: "Natal", comum: "Tempo Comum",
  quaresma: "Quaresma", triduo: "Tríduo", pascoa: "Páscoa",
};

// Mapeia qualquer rota para o módulo principal correspondente
function getActiveModule(pathname: string): string {
  if (pathname.startsWith("/escalas") || pathname.startsWith("/sacristia") || pathname.startsWith("/relatorios")) return "/escalas";
  if (pathname.startsWith("/substituicoes")) return "/substituicoes";
  if (pathname.startsWith("/membros") || pathname.startsWith("/auditoria") || pathname.startsWith("/solicitacoes")) return "/membros";
  if (pathname.startsWith("/ranking") || pathname.startsWith("/suspensoes")) return "/ranking";
  if (pathname.startsWith("/espiritualidade")) return "/espiritualidade";
  if (pathname.startsWith("/formacoes")) return "/formacoes";
  if (pathname.startsWith("/ocorrencias")) return "/ocorrencias";
  if (pathname.startsWith("/configuracoes")) return "/configuracoes/paroquia";
  if (pathname.startsWith("/painel")) return "/painel";
  return pathname;
}

export const Route = createFileRoute("/_authenticated")({
  component: AuthLayout,
});

function AuthLayout() {
  const { user, profile, loading, isServidor, hasAdminAccess, roles, isAdmin, isCoordenador, isLider } = useAuth();
  // isLimitedCoord: Vice-Coordenador (não é coordenador pleno/admin)
  const isLimitedCoord = isCoordenador && !isAdmin;
  // isSecretario: Secretário/Auxiliar (lider sem coordenação)
  const isSecretario = isLider && !isAdmin && !isCoordenador;
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const today = new Date();
  const year = today.getFullYear();

  const { data: paroquia } = useQuery({
    queryKey: ["header-paroquia", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      if (!profile?.paroquia_id) return null;
      const { data } = await supabase
        .from("paroquias")
        .select("nome, diocese")
        .eq("id", profile.paroquia_id)
        .maybeSingle();
      return data;
    },
  });

  const liturgy = useMemo(() => {
    const days = getLiturgicalDays(year);
    const todayKey = format(today, "yyyy-MM-dd");
    return days.find((d) => format(d.date, "yyyy-MM-dd") === todayKey);
  }, [today, year]);

  // Badge de solicitações pendentes em Membros
  const { data: solicitacoesPendentes = 0 } = useQuery<number>({
    queryKey: ["solicitacoes-pendentes-count", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id && !isLimitedCoord,
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { count } = await anyDb
        .from("solicitacoes_membros")
        .select("id", { count: "exact", head: true })
        .eq("paroquia_id", profile!.paroquia_id)
        .eq("status", "pendente");
      return count ?? 0;
    },
  });

  // Badge de ocorrências abertas
  const { data: ocorrenciasAbertas = 0 } = useQuery<number>({
    queryKey: ["ocorrencias-abertas-count", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id && !isLimitedCoord,
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data } = await anyDb.rpc("get_ocorrencias_paroquia", {
        p_paroquia_id: profile!.paroquia_id,
        p_status: "aberta",
      });
      return (data ?? []).length as number;
    },
  });

  // Badge de substituições pendentes no menu
  const { data: substituicoesPendentes = 0 } = useQuery<number>({
    queryKey: ["substituicoes-pendentes-count", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id,
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { count } = await anyDb
        .from("substituicoes")
        .select("id", { count: "exact", head: true })
        .eq("paroquia_id", profile!.paroquia_id)
        .in("status", ["solicitada", "com_voluntario"]);
      return count ?? 0;
    },
  });

  // Badge de notificações não lidas (header Bell)
  const { data: notifsNaoLidas = 0 } = useQuery<number>({
    queryKey: ["admin-notif-unread", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id,
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { count } = await anyDb
        .from("notificacoes")
        .select("id", { count: "exact", head: true })
        .eq("paroquia_id", profile!.paroquia_id)
        .eq("lida", false)
        .or("apenas_admin.eq.true,apenas_coordenacao.eq.true");
      return count ?? 0;
    },
  });

  useEffect(() => {
    if (!loading && !user) navigate({ to: "/login" });
  }, [loading, user, navigate]);

  useEffect(() => {
    if (!loading && user && isServidor) {
      navigate({ to: "/portal-membro/home" });
    }
  }, [loading, user, isServidor, navigate]);

  useEffect(() => {
    if (!loading && user && roles.length === 0) {
      navigate({ to: "/membro/login" });
    }
  }, [loading, user, roles, navigate]);

  useEffect(() => {
    if (!loading && user && roles.length > 0 && !hasAdminAccess && !isServidor) {
      navigate({ to: "/acesso-negado" });
    }
  }, [loading, user, roles, hasAdminAccess, isServidor, navigate]);

  useEffect(() => {
    if (loading || !user || !hasAdminAccess || isServidor) return;

    const mfaToken = sessionStorage.getItem("admin_mfa_token");
    if (!mfaToken) {
      navigate({ to: "/auth/admin-mfa" });
      return;
    }

    supabase
      .rpc("check_admin_mfa_session", { p_session_token: mfaToken })
      .then(({ data }) => {
        if (!(data as any)?.valid) {
          sessionStorage.removeItem("admin_mfa_token");
          navigate({ to: "/auth/admin-mfa" });
        }
      });
  }, [loading, user, hasAdminAccess, isServidor, navigate]);

  useEffect(() => {
    if (!loading && user && profile && !profile.paroquia_id && pathname !== "/onboarding" && hasAdminAccess) {
      navigate({ to: "/onboarding" });
    }
  }, [loading, user, profile, pathname, hasAdminAccess, navigate]);

  // Subscription status guard
  const { data: subscriptionStatus } = useQuery({
    queryKey: ["sub-status-guard", profile?.paroquia_id],
    enabled: !!profile?.paroquia_id && hasAdminAccess && !roles.includes("super_admin"),
    staleTime: 2 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    queryFn: async () => {
      const { data } = await anyDb
        .from("subscriptions")
        .select("status")
        .eq("paroquia_id", profile!.paroquia_id)
        .maybeSingle();
      return (data as { status: string } | null)?.status ?? null;
    },
  });

  useEffect(() => {
    if (!subscriptionStatus) return;
    if (["blocked", "suspended", "canceled"].includes(subscriptionStatus) && pathname !== "/trial-expirado" && pathname !== "/assinatura") {
      navigate({ to: "/trial-expirado" });
    }
  }, [subscriptionStatus, pathname, navigate]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    localStorage.getItem("sidebar-collapsed") === "true"
  );
  function toggleSidebar() {
    setSidebarCollapsed((v) => {
      const next = !v;
      localStorage.setItem("sidebar-collapsed", String(next));
      return next;
    });
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen grid place-items-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (pathname === "/onboarding") return <Outlet />;

  // ── Fonte única de navegação ─────────────────────────────────────────
  type NavItem = { to: string; label: string; icon: React.ElementType; badge?: number; color?: string };

  const isSuperAdmin = roles.includes("super_admin");
  const activeModule = getActiveModule(pathname);

  // Navegação principal
  const mainNav: NavItem[] = [
    { to: "/painel",                 label: "Painel",        icon: LayoutDashboard,  color: "bg-slate-600" },
    // Secretário (isSecretario) acessa só sacristia — sem escalas, membros, etc.
    ...(isSecretario ? [
      { to: "/sacristia", label: "Sacristia", icon: CheckCircle2, color: "bg-blue-600" },
    ] : [
      { to: "/escalas",       label: "Escalas",       icon: Calendar,       color: "bg-blue-600" },
      { to: "/substituicoes", label: "Substituições",  icon: ArrowLeftRight, color: "bg-orange-500", badge: substituicoesPendentes },
    ]),
    // Vice e admin veem membros; secretário não
    ...(!isLimitedCoord && !isSecretario ? [{ to: "/membros", label: "Membros", icon: Users, badge: solicitacoesPendentes, color: "bg-emerald-600" }] : []),
    // Vice vê membros também (pode gerenciar presenças)
    ...(isLimitedCoord ? [{ to: "/membros", label: "Membros", icon: Users, color: "bg-emerald-600" }] : []),
    ...(!isSecretario ? [
      { to: "/ranking",        label: "Ranking",    icon: Trophy,       color: "bg-amber-600" },
      { to: "/espiritualidade",label: "Liturgia",   icon: BookOpen,     color: "bg-violet-600" },
      { to: "/formacoes",      label: "Pastoral",   icon: Leaf,         color: "bg-teal-600" },
      ...(roles.some((role) => ["coordenador", "admin_paroquial", "super_admin"].includes(role)) ? [{ to: "/comunicacao-pastoral", label: "Comunicados", icon: MessageSquare, color: "bg-cyan-600" }] : []),
      ...(roles.some((role) => ["coordenador", "admin_paroquial", "super_admin"].includes(role)) ? [{ to: "/consultas-disponibilidade", label: "Consultas", icon: ClipboardList, color: "bg-orange-500" }] : []),
      { to: "/ocorrencias",    label: "Ocorrências",icon: AlertCircle,  color: "bg-red-500", badge: ocorrenciasAbertas },
    ] : []),
    // Configuração visível apenas para admin pleno
    ...(isAdmin ? [{ to: "/configuracoes/paroquia", label: "Configuração", icon: Settings, color: "bg-indigo-600" }] : []),
  ];

  // Itens secundários para o drawer (extra e utilitários)
  const drawerItems: NavItem[] = [
    { to: "/notificacoes",   label: "Notificações",  icon: Bell,       color: "bg-rose-500",  badge: notifsNaoLidas },
    { to: "/minha-conta",    label: "Minha Conta",   icon: UserCircle, color: "bg-slate-500" },
    { to: "/ajuda",          label: "Ajuda",         icon: HelpCircle, color: "bg-sky-600" },
    ...(isSuperAdmin ? [{ to: "/superadmin/dashboard", label: "Super Admin", icon: Shield, color: "bg-blue-700" }] : []),
  ];

  // No mobile o bottom nav exibe 4 itens (2 + FAB + 2).
  // Os itens a partir do índice 4 ficam acessíveis pelo drawer do FAB.
  const mobileNavOverflow = mainNav.slice(4);

  // getActiveModule mapeia /sacristia para "/escalas" (sub-rota do módulo Escalas
  // para quem tem acesso pleno). Para o secretário, /sacristia é item de 1º nível
  // — precisa do próprio match para o highlight funcionar.
  function isNavItemActive(item: NavItem): boolean {
    if (item.to === "/sacristia") return pathname.startsWith("/sacristia");
    return activeModule === item.to;
  }

  async function logout() {
    sessionStorage.removeItem("admin_mfa_token");
    await supabase.auth.signOut();
    navigate({ to: "/login" });
  }

  return (
    <PageTabsProvider>
    <PWABanners paroquiaId={profile?.paroquia_id} />
    <div className="flex flex-col lg:h-screen lg:flex-row lg:overflow-hidden bg-background">
      {/* Desktop sidebar */}
      <aside className={`hidden lg:flex flex-col bg-sidebar/95 text-sidebar-foreground border-r border-sidebar-border/70 shrink-0 shadow-altar overflow-hidden transition-all duration-[260ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] ${sidebarCollapsed ? "w-16" : "w-56"}`}>
        {/* Logo */}
        <div className={`flex h-16 items-center border-b border-sidebar-border/70 shrink-0 ${sidebarCollapsed ? "justify-center px-2" : "gap-3 px-4"}`}>
          <Link to="/painel" className="flex items-center gap-3 min-w-0">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-gold shadow-gold transition-transform duration-200 hover:scale-105">
              <Flame className="h-4.5 w-4.5 text-white" />
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0 animate-fade-in">
                <p className="text-[13px] font-bold truncate text-sidebar-foreground">Lumen Pastoral</p>
                <p className="text-[10px] text-sidebar-foreground/50 truncate">Gestão Paroquial</p>
              </div>
            )}
          </Link>
        </div>

        {/* Nav */}
        <nav className={`flex-1 py-3 space-y-0.5 overflow-y-auto ${sidebarCollapsed ? "px-2" : "px-2.5"}`}>
          {mainNav.map((item) => {
            const active = isNavItemActive(item);
            return (
              <Link
                key={item.to}
                to={item.to}
                title={sidebarCollapsed ? item.label : undefined}
                className={`group relative flex items-center rounded-xl py-2 text-sm transition-all duration-150 press-scale tap-highlight ${
                  sidebarCollapsed ? "justify-center px-2" : "gap-3 px-2.5"
                } ${
                  active
                    ? "bg-sidebar-accent text-sidebar-primary font-semibold"
                    : "text-sidebar-foreground/60 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground font-medium"
                }`}
              >
                {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-sidebar-primary animate-nav-pip" />}
                {/* Icon badge iOS-style */}
                <span className={`shrink-0 h-7 w-7 rounded-lg flex items-center justify-center transition-all duration-150 ${
                  active
                    ? `${item.color ?? "bg-primary"} shadow-sm`
                    : "bg-sidebar-foreground/8 group-hover:bg-sidebar-foreground/14"
                }`}>
                  <item.icon className={`h-3.5 w-3.5 ${active ? "text-white" : "text-sidebar-foreground/70"}`} />
                </span>
                {!sidebarCollapsed && (
                  <span className="truncate flex-1 animate-fade-in text-[13px]">{item.label}</span>
                )}
                {!sidebarCollapsed && (item.badge ?? 0) > 0 && (
                  <span className="inline-flex h-4.5 min-w-[1.125rem] items-center justify-center rounded-full bg-amber-500 text-white text-[9px] font-bold px-1 shrink-0 animate-bounce-in">
                    {(item.badge ?? 0) > 9 ? "9+" : item.badge}
                  </span>
                )}
                {sidebarCollapsed && (item.badge ?? 0) > 0 && (
                  <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-amber-500 ring-1 ring-sidebar" />
                )}
                {sidebarCollapsed && (
                  <span className="absolute left-full ml-2.5 z-50 hidden group-hover:flex items-center rounded-lg bg-popover border border-border px-2.5 py-1.5 text-xs font-semibold text-popover-foreground shadow-lg whitespace-nowrap pointer-events-none">
                    {item.label}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* Footer */}
        <div className={`border-t border-sidebar-border/60 shrink-0 ${sidebarCollapsed ? "p-2 space-y-1.5" : "p-2.5 space-y-1"}`}>
          {!sidebarCollapsed && (
            <Link
              to="/minha-conta"
              className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-sidebar-accent/60 transition group animate-fade-in"
            >
              <div className="h-7 w-7 rounded-lg bg-sidebar-foreground/10 flex items-center justify-center text-[10px] font-bold text-sidebar-foreground shrink-0">
                {(profile?.nome_completo ?? "?").split(" ").filter(Boolean).slice(0, 2).map((n: string) => n[0]).join("").toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[12px] font-semibold text-sidebar-foreground/90 truncate leading-tight">{profile?.nome_completo?.split(" ")[0]}</p>
                <p className="text-[10px] text-sidebar-foreground/40 truncate">{profile?.email}</p>
              </div>
              <UserCircle className="h-3.5 w-3.5 text-sidebar-foreground/30 group-hover:text-sidebar-foreground/60 transition shrink-0" />
            </Link>
          )}
          {sidebarCollapsed && (
            <Link to="/minha-conta" title="Minha Conta"
              className="w-full flex justify-center items-center rounded-xl p-2 hover:bg-sidebar-accent/50 transition"
            >
              <UserCircle className="h-4 w-4 text-sidebar-foreground/50" />
            </Link>
          )}
          <Link
            to="/ajuda"
            title="Ajuda"
            className={`flex items-center rounded-xl text-xs text-sidebar-foreground/50 transition hover:bg-sidebar-accent/40 hover:text-sidebar-foreground/80 ${sidebarCollapsed ? "justify-center p-2" : "gap-1.5 px-2.5 py-1.5"}`}
          >
            <HelpCircle className="h-3.5 w-3.5 shrink-0" />
            {!sidebarCollapsed && <span className="animate-fade-in">Ajuda</span>}
          </Link>
          <div className={`flex ${sidebarCollapsed ? "flex-col" : "flex-row"} gap-1`}>
            <button
              onClick={logout}
              title="Sair"
              className={`flex-1 inline-flex items-center rounded-xl bg-destructive/10 text-xs font-semibold text-destructive transition hover:bg-destructive/20 press-scale tap-highlight ${sidebarCollapsed ? "justify-center p-2" : "gap-1.5 px-2.5 py-2"}`}
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" />
              {!sidebarCollapsed && <span className="animate-fade-in">Sair</span>}
            </button>
            <button
              onClick={toggleSidebar}
              title={sidebarCollapsed ? "Expandir menu" : "Recolher menu"}
              className={`inline-flex items-center rounded-xl bg-sidebar-foreground/6 text-xs text-sidebar-foreground/40 transition hover:bg-sidebar-foreground/12 hover:text-sidebar-foreground/70 press-scale tap-highlight ${sidebarCollapsed ? "justify-center p-2 w-full" : "gap-1.5 px-2.5 py-2"}`}
            >
              {sidebarCollapsed
                ? <PanelLeftOpen className="h-3.5 w-3.5 shrink-0" />
                : <><PanelLeftClose className="h-3.5 w-3.5 shrink-0" /><span className="animate-fade-in">Recolher</span></>
              }
            </button>
          </div>
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0 lg:overflow-hidden">
        <header className="sticky top-0 z-30 border-b border-border/60 glass shadow-[0_1px_0_0_var(--color-border)]">
          {/* Faixa litúrgica no topo */}
          {liturgy && (
            <div
              className="h-0.5 w-full"
              style={{ background: `linear-gradient(to right, ${LITURGICAL_COLOR_HEX[liturgy.color]}cc, ${LITURGICAL_COLOR_HEX[liturgy.color]}44)` }}
            />
          )}
          <div className="mx-auto flex h-13 items-center gap-3 px-4 sm:px-5 lg:px-6 max-w-7xl w-full">
            {/* Mobile: logo pequena */}
            <Link to="/painel" className="lg:hidden flex items-center gap-2 shrink-0 mr-1">
              <div className="h-8 w-8 grid place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm">
                <Flame className="h-4 w-4" />
              </div>
            </Link>

            <div className="flex-1 min-w-0 overflow-hidden">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-sm font-semibold text-foreground truncate leading-snug">
                  {paroquia?.nome ?? "Sua paróquia"}
                </h1>
                {paroquia?.diocese && (
                  <span className="hidden md:inline text-xs text-muted-foreground/70 truncate shrink-0 font-normal">
                    · {paroquia.diocese}
                  </span>
                )}
              </div>
              {liturgy ? (
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: LITURGICAL_COLOR_HEX[liturgy.color] }}
                  />
                  <span className="text-[10px] text-muted-foreground truncate">
                    {liturgy.name}
                    <span className="hidden sm:inline"> · {LITURGICAL_COLOR_LABEL[liturgy.color]} · {LITURGICAL_SEASON_LABEL[(liturgy.season as string) ?? "comum"]}</span>
                  </span>
                </div>
              ) : (
                <p className="text-[10px] text-muted-foreground">Painel Pastoral</p>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Link
                to="/notificacoes"
                className="btn-icon relative"
                title="Notificações"
                aria-label="Notificações"
              >
                <Bell className="h-4 w-4" />
                {notifsNaoLidas > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-background" />
                )}
              </Link>
              <Link
                to="/minha-conta"
                className="hidden sm:inline-flex lg:hidden btn-icon"
                title="Minha conta"
              >
                <UserCircle className="h-4 w-4" />
              </Link>
              <button
                onClick={logout}
                className="hidden sm:inline-flex lg:hidden items-center gap-1.5 h-9 px-3 rounded-xl bg-destructive/8 text-xs font-semibold text-destructive transition hover:bg-destructive/15 active:scale-95"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sair
              </button>
              <button
                onClick={() => setMenuOpen(true)}
                className="sm:hidden relative btn-icon"
                aria-label="Menu"
              >
                <UserCircle className="h-4.5 w-4.5" />
                {(notifsNaoLidas > 0 || solicitacoesPendentes > 0 || ocorrenciasAbertas > 0) && (
                  <span className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-background" />
                )}
              </button>
            </div>
          </div>
        </header>

        <TrialBanner />
        <LayoutTabBar />

        <GlobalSearch />

        <main className="flex-1 overflow-x-hidden min-w-0 w-full lg:overflow-y-auto">
          <div className="mx-auto max-w-7xl px-4 pt-6 pb-32 sm:px-6 lg:px-8 lg:pb-10 min-w-0 w-full">
            <PageTransition>
              <Outlet />
            </PageTransition>
          </div>
        </main>

        {/* Drawer "Mais" — perfil + itens secundários */}
        <Drawer open={menuOpen} onOpenChange={setMenuOpen}>
          <DrawerContent className="max-h-[85vh]">
            <DrawerHeader className="px-5 pt-5 pb-4 border-b border-border/60">
              <div className="flex items-center gap-3">
                <div className="h-11 w-11 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-sm shrink-0 ring-2 ring-primary/20">
                  {(profile?.nome_completo ?? "?").split(" ").filter(Boolean).slice(0, 2).map((n: string) => n[0]).join("").toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <DrawerTitle className="font-semibold text-sm leading-tight truncate">{profile?.nome_completo}</DrawerTitle>
                  <p className="text-[11px] text-muted-foreground truncate mt-0.5">{profile?.email}</p>
                </div>
                <Link
                  to="/minha-conta"
                  onClick={() => setMenuOpen(false)}
                  className="shrink-0 rounded-xl bg-muted/70 px-3 py-1.5 text-xs font-semibold text-foreground/70 hover:bg-muted hover:text-foreground transition"
                >
                  Editar
                </Link>
              </div>
            </DrawerHeader>

            <div className="px-4 py-4 overflow-y-auto space-y-4">
              {/* Páginas que transbordam do bottom nav — garantem acesso a tudo no mobile */}
              {mobileNavOverflow.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground mb-3 px-1">Módulos</p>
                  <div className="grid grid-cols-4 gap-2">
                    {mobileNavOverflow.map((item, i) => {
                      const active = isNavItemActive(item);
                      return (
                        <Link
                          key={item.to}
                          to={item.to}
                          onClick={() => setMenuOpen(false)}
                          style={{ animationDelay: `${i * 30}ms` }}
                          className={`relative flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3 text-center transition-all duration-150 active:scale-[0.93] animate-slide-up ${
                            active
                              ? "bg-primary/10 text-primary ring-1 ring-primary/20"
                              : "bg-muted/40 text-foreground/70 hover:bg-muted hover:text-foreground hover:scale-[1.03]"
                          }`}
                        >
                          <div className={`h-9 w-9 rounded-xl flex items-center justify-center ${
                            active ? "bg-primary/15" : (item.color ?? "bg-slate-500")
                          }`}>
                            <item.icon className={`h-5 w-5 ${active ? "text-primary" : "text-white"}`} />
                          </div>
                          <span className="text-[10px] font-medium leading-tight">{item.label}</span>
                          {(item.badge ?? 0) > 0 && (
                            <span className="absolute top-2 right-2 h-4 min-w-[1rem] flex items-center justify-center rounded-full bg-amber-500 text-white text-[8px] font-bold px-0.5">
                              {(item.badge ?? 0) > 9 ? "9+" : item.badge}
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Itens utilitários */}
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground mb-3 px-1">Acesso rápido</p>
                <div className="grid grid-cols-4 gap-2">
                  {drawerItems.map((item, i) => {
                    const active = pathname === item.to || pathname.startsWith(item.to + "/");
                    return (
                      <Link
                        key={item.to}
                        to={item.to}
                        onClick={() => setMenuOpen(false)}
                        style={{ animationDelay: `${i * 30}ms` }}
                        className={`relative flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3 text-center transition-all duration-150 active:scale-[0.93] animate-slide-up ${
                          active
                            ? "bg-primary/10 text-primary ring-1 ring-primary/20"
                            : "bg-muted/40 text-foreground/70 hover:bg-muted hover:text-foreground hover:scale-[1.03]"
                        }`}
                      >
                        <div className={`h-9 w-9 rounded-xl flex items-center justify-center ${
                          active ? "bg-primary/15" : (item.color ?? "bg-slate-500")
                        }`}>
                          <item.icon className={`h-5 w-5 ${active ? "text-primary" : "text-white"}`} />
                        </div>
                        <span className="text-[10px] font-medium leading-tight">{item.label}</span>
                        {(item.badge ?? 0) > 0 && (
                          <span className="absolute top-2 right-2 h-4 min-w-[1rem] flex items-center justify-center rounded-full bg-amber-500 text-white text-[8px] font-bold px-0.5">
                            {(item.badge ?? 0) > 9 ? "9+" : item.badge}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>

            <DrawerFooter className="pt-0 pb-5">
              <button
                onClick={() => { setMenuOpen(false); logout(); }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-destructive/10 px-4 py-3 text-sm font-semibold text-destructive transition hover:bg-destructive/15 active:scale-[0.98]"
              >
                <LogOut className="h-4 w-4" />
                Sair da conta
              </button>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>

        {/* ── Mobile bottom navigation (FAB pattern) ───────── */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 glass border-t border-border/50 safe-area-pb" style={{ boxShadow: "0 -1px 0 0 var(--color-border), 0 -8px 24px rgba(0,0,0,0.07)" }}>
          <div className="flex items-stretch h-[58px]">

            {/* 2 itens esquerda: Painel, Escalas */}
            {mainNav.slice(0, 2).map((item) => {
              const active = isNavItemActive(item);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex-1 flex flex-col items-center justify-center gap-0.5 pb-1 min-w-0 relative tap-highlight transition-colors duration-150 active:scale-[0.88] ${
                    active ? "text-primary" : "text-muted-foreground"
                  }`}
                >
                  {active && <span className="nav-active-pip" />}
                  <div className={`relative mt-2 transition-all duration-200 ${active ? "scale-110" : "scale-100"}`}>
                    <div className={`absolute inset-[-6px] rounded-xl transition-all duration-200 ${active ? "bg-primary/10" : "bg-transparent"}`} />
                    <item.icon className={`h-[19px] w-[19px] shrink-0 relative transition-all duration-200 ${active ? "stroke-[2.3]" : "stroke-[1.6]"}`} />
                    {(item.badge ?? 0) > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-card animate-bounce-in" />
                    )}
                  </div>
                  <span className={`text-[9px] leading-none truncate max-w-full px-1 mt-0.5 transition-all duration-150 ${active ? "font-bold" : "font-medium"}`}>
                    {item.label}
                  </span>
                </Link>
              );
            })}

            {/* Centro: FAB Lumen */}
            <div className="flex-1 relative flex flex-col items-center justify-end pb-1.5">
              <button
                onClick={() => setMenuOpen(!menuOpen)}
                className={`absolute -top-5 h-[54px] w-[54px] rounded-full bg-primary text-primary-foreground
                  flex items-center justify-center tap-highlight
                  shadow-[0_8px_28px_oklch(0.22_0.03_260/0.45)]
                  transition-all duration-200 active:scale-90
                  ${menuOpen ? "scale-95 rotate-90" : "scale-100 hover:scale-105"}`}
                aria-label="Menu"
              >
                {menuOpen
                  ? <X className="h-[22px] w-[22px] transition-all duration-200" />
                  : <Flame className="h-[22px] w-[22px] transition-all duration-200" />
                }
              </button>
              <span className={`text-[9px] font-semibold leading-none transition-colors duration-150 ${menuOpen ? "text-primary" : "text-muted-foreground"}`}>
                Mais
              </span>
            </div>

            {/* 2 itens direita: Substituições, Membros */}
            {mainNav.slice(2, 4).map((item) => {
              const active = isNavItemActive(item);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex-1 flex flex-col items-center justify-center gap-0.5 pb-1 min-w-0 relative tap-highlight transition-colors duration-150 active:scale-[0.88] ${
                    active ? "text-primary" : "text-muted-foreground"
                  }`}
                >
                  {active && <span className="nav-active-pip" />}
                  <div className={`relative mt-2 transition-all duration-200 ${active ? "scale-110" : "scale-100"}`}>
                    <div className={`absolute inset-[-6px] rounded-xl transition-all duration-200 ${active ? "bg-primary/10" : "bg-transparent"}`} />
                    <item.icon className={`h-[19px] w-[19px] shrink-0 relative transition-all duration-200 ${active ? "stroke-[2.3]" : "stroke-[1.6]"}`} />
                    {(item.badge ?? 0) > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-card animate-bounce-in" />
                    )}
                  </div>
                  <span className={`text-[9px] leading-none truncate max-w-full px-1 mt-0.5 transition-all duration-150 ${active ? "font-bold" : "font-medium"}`}>
                    {item.label}
                  </span>
                </Link>
              );
            })}

          </div>
        </nav>
      </div>
    </div>
    </PageTabsProvider>
  );
}

function LayoutTabBar() {
  const tabs = usePageTabs();
  if (tabs.length === 0) return null;
  return (
    <div className="shrink-0 border-b border-border/40 bg-background/95 backdrop-blur-sm z-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <ModuleTabBar tabs={tabs} />
      </div>
    </div>
  );
}
