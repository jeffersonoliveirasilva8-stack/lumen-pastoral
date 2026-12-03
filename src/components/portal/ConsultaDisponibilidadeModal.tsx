import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ClipboardList, Clock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyDb = supabase as any;

type Consulta = {
  id: string;
  titulo: string;
  prazo_resposta: string;
  pode_responder: boolean;
  respondido_em: string | null;
};

const WELCOME_KEY = "lumen_welcome_seen_v1";
const dismissKey = (membroId: string) => `consulta_card_dispensado_${membroId}`;

/**
 * Card exibido assim que o membro abre o app logado, enquanto houver consulta
 * de disponibilidade pendente. "Agora não" dispensa até o próximo login
 * (sessionStorage); responder faz o card sumir de vez. Não bloqueia nada.
 */
export function ConsultaDisponibilidadeModal({
  membroId,
}: {
  membroId: string;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const { data } = useQuery<Consulta[]>({
    queryKey: ["pm-consultas", membroId],
    staleTime: 2 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await anyDb.rpc("membro_listar_consultas");
      if (error) return [];
      return data ?? [];
    },
  });

  const pendentes = (data ?? []).filter(
    (c) => c.pode_responder && !c.respondido_em,
  );
  const assinatura = pendentes
    .map((c) => c.id)
    .sort()
    .join(",");

  useEffect(() => {
    if (!assinatura) {
      setOpen(false);
      return;
    }
    if (sessionStorage.getItem(dismissKey(membroId)) === assinatura) return;
    // Espera o tour de boas-vindas e qualquer outro diálogo aberto (ex.: opt-in
    // do WhatsApp) terminarem, para nunca empilhar dois modais.
    let t: ReturnType<typeof setTimeout>;
    const tentar = () => {
      const livre =
        !!localStorage.getItem(WELCOME_KEY) &&
        !document.querySelector('[role="dialog"]');
      if (livre) setOpen(true);
      else t = setTimeout(tentar, 1000);
    };
    t = setTimeout(tentar, 1200);
    return () => clearTimeout(t);
  }, [assinatura, membroId]);

  function dispensar() {
    sessionStorage.setItem(dismissKey(membroId), assinatura);
    setOpen(false);
  }

  if (pendentes.length === 0) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : dispensar())}>
      <DialogContent className="max-w-sm rounded-2xl">
        <DialogHeader className="items-center text-center">
          <div className="h-14 w-14 rounded-2xl bg-amber-500/15 text-amber-600 flex items-center justify-center mb-2">
            <ClipboardList className="h-7 w-7" />
          </div>
          <DialogTitle className="font-serif text-xl">
            Consulta de disponibilidade
          </DialogTitle>
          <DialogDescription>
            {pendentes.length === 1
              ? "A coordenação quer saber se você consegue servir."
              : `${pendentes.length} consultas esperam sua resposta.`}
          </DialogDescription>
        </DialogHeader>

        <ul className="space-y-2">
          {pendentes.map((c) => (
            <li
              key={c.id}
              className="rounded-xl border border-amber-200 bg-amber-50/60 dark:bg-amber-950/20 p-3"
            >
              <p className="font-medium text-sm">{c.titulo}</p>
              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                <Clock className="h-3 w-3" />
                Responder até{" "}
                {format(new Date(c.prazo_resposta), "dd/MM 'às' HH:mm")}
              </p>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-2">
          <Button
            onClick={() => {
              setOpen(false);
              navigate({ to: "/portal-membro/disponibilidade" });
            }}
          >
            Responder agora
          </Button>
          <Button variant="ghost" onClick={dispensar}>
            Agora não
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
