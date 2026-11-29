import { useState, useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Calendar, ArrowLeftRight, User, CheckCircle2,
  CalendarOff, Bell, ChevronRight, Sparkles, HelpCircle,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

// Cache local (evita uma ida ao banco). A fonte da verdade é
// membros.boas_vindas_vistas_em (migration 250): o localStorage some no navegador
// interno do WhatsApp, em outro aparelho ou ao limpar dados do navegador.
const STORAGE_KEY = "lumen_welcome_seen_v1";

function lerCacheLocal(): boolean {
  try {
    return !!localStorage.getItem(STORAGE_KEY);
  } catch {
    return false;
  }
}

function gravarCacheLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // localStorage indisponível (modo privado restrito) — o banco já guarda
  }
}

function marcarNoBanco() {
  anyDb.rpc("portal_marcar_boas_vindas_vistas").then(
    () => {},
    () => {},
  );
}

type Step = {
  icon: React.FC<{ className?: string }>;
  color: string;
  title: string;
  text: string;
};

const STEPS_MEMBRO: Step[] = [
  {
    icon: Sparkles,
    color: "bg-amber-100 text-amber-600",
    title: "Bem-vindo ao Portal do Servidor!",
    text: "Este é o seu espaço para acompanhar escalas, confirmar presenças e se manter conectado com a pastoral. Veja um rápido resumo do que você pode fazer aqui.",
  },
  {
    icon: Calendar,
    color: "bg-blue-100 text-blue-600",
    title: "Escalas",
    text: "Veja todas as missas em que você está escalado. Confirme ou recuse sua presença — faça isso logo após receber a notificação para facilitar o planejamento da coordenação.",
  },
  {
    icon: Bell,
    color: "bg-rose-100 text-rose-600",
    title: "Avisos e notificações",
    text: "A coordenação pode enviar avisos para toda a equipe. Fique de olho no sino no topo da tela para não perder nada importante.",
  },
  {
    icon: User,
    color: "bg-emerald-100 text-emerald-600",
    title: "Mantenha seu perfil atualizado",
    text: "Acesse Perfil para atualizar telefone, foto e dados pessoais. Em 'Disponibilidade semanal' você define quais dias nunca pode ser escalado.",
  },
];

const STEPS_COORD: Step[] = [
  {
    icon: Sparkles,
    color: "bg-amber-100 text-amber-600",
    title: "Bem-vindo ao Portal do Servidor!",
    text: "Este é o seu espaço para acompanhar escalas, confirmar presenças e se manter conectado com a pastoral. Veja um rápido resumo do que você pode fazer aqui.",
  },
  {
    icon: Calendar,
    color: "bg-blue-100 text-blue-600",
    title: "Escalas",
    text: "Veja todas as missas em que você está escalado. Confirme ou recuse sua presença — faça isso logo após receber a notificação para facilitar o planejamento da coordenação.",
  },
  {
    icon: CalendarOff,
    color: "bg-violet-100 text-violet-600",
    title: "Registre indisponibilidades",
    text: "Se você tiver uma viagem ou compromisso fixo, registre como indisponibilidade. O sistema leva isso em conta ao gerar novas escalas automaticamente.",
  },
  {
    icon: ArrowLeftRight,
    color: "bg-teal-100 text-teal-600",
    title: "Substituições",
    text: "Acompanhe pedidos de substituição da equipe pela aba Substituições. Você pode gerenciar quem cobre quem e manter a escala completa.",
  },
  {
    icon: Bell,
    color: "bg-rose-100 text-rose-600",
    title: "Avisos e notificações",
    text: "A coordenação pode enviar avisos para toda a equipe. Fique de olho no sino no topo da tela para não perder nada importante.",
  },
  {
    icon: User,
    color: "bg-emerald-100 text-emerald-600",
    title: "Mantenha seu perfil atualizado",
    text: "Acesse Perfil para atualizar telefone, foto e dados pessoais. Em 'Disponibilidade semanal' você define quais dias nunca pode ser escalado.",
  },
];

type Props = {
  membroId: string;
  isCoordenador?: boolean;
  /** Enquanto true, o guia não abre (ex.: membro ainda completando o cadastro). */
  adiar?: boolean;
};

export function WelcomeGuide({ membroId, isCoordenador = false, adiar = false }: Props) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const navigate = useNavigate();
  const STEPS = isCoordenador ? STEPS_COORD : STEPS_MEMBRO;

  useEffect(() => {
    if (adiar || !membroId) return;
    let cancelado = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    (async () => {
      const vistoLocal = lerCacheLocal();
      const { data, error } = await anyDb
        .from("membros")
        .select("boas_vindas_vistas_em")
        .eq("id", membroId)
        .maybeSingle();
      if (cancelado) return;

      if (error) {
        // Coluna ainda não existe (migration 250 não aplicada) ou falha de rede:
        // mantém o comportamento antigo, só pelo localStorage.
        if (!vistoLocal) timer = setTimeout(() => setOpen(true), 800);
        return;
      }

      if (data?.boas_vindas_vistas_em) {
        gravarCacheLocal();
        return;
      }
      if (vistoLocal) {
        // Já viu neste aparelho antes da migration: só sincroniza com o banco.
        marcarNoBanco();
        return;
      }
      // pequeno delay para não conflitar com animação de entrada da página
      timer = setTimeout(() => setOpen(true), 800);
    })();

    return () => {
      cancelado = true;
      if (timer) clearTimeout(timer);
    };
  }, [membroId, adiar]);

  function handleClose() {
    gravarCacheLocal();
    marcarNoBanco();
    setOpen(false);
  }

  function handleNext() {
    if (step < STEPS.length - 1) {
      setStep((s) => s + 1);
    } else {
      handleClose();
    }
  }

  function handleHelp() {
    handleClose();
    navigate({ to: "/portal-membro/ajuda" });
  }

  const current = STEPS[step];
  const Icon = current.icon;
  const isLast = step === STEPS.length - 1;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) handleClose(); }}>
      <DialogContent className="max-w-sm mx-auto">
        <DialogHeader>
          <DialogTitle className="sr-only">Guia de boas-vindas</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col items-center text-center gap-4 pt-2">
          {/* Ícone */}
          <div className={`h-16 w-16 rounded-2xl flex items-center justify-center ${current.color}`}>
            <Icon className="h-8 w-8" />
          </div>

          {/* Conteúdo */}
          <div className="space-y-2 px-2">
            <h2 className="font-serif text-xl leading-snug">{current.title}</h2>
            <p className="text-sm text-muted-foreground leading-relaxed">{current.text}</p>
          </div>

          {/* Dots de progresso */}
          <div className="flex gap-1.5">
            {STEPS.map((_, i) => (
              <div
                key={i}
                className={`h-1.5 rounded-full transition-all ${
                  i === step ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/30"
                }`}
              />
            ))}
          </div>

          {/* Ações */}
          <div className="w-full space-y-2 pt-1">
            <Button className="w-full gap-1.5" onClick={handleNext}>
              {isLast ? (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  Entendido, vamos começar!
                </>
              ) : (
                <>
                  Próximo
                  <ChevronRight className="h-4 w-4" />
                </>
              )}
            </Button>

            {isLast && (
              <Button variant="ghost" size="sm" className="w-full gap-1.5 text-xs" onClick={handleHelp}>
                <HelpCircle className="h-3.5 w-3.5" />
                Ver guia completo de ajuda
              </Button>
            )}

            {!isLast && (
              <Button variant="ghost" size="sm" className="w-full text-xs text-muted-foreground" onClick={handleClose}>
                Pular introdução
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
