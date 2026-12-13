// Pergunta à coordenação, mostrando o motivo, se quer escalar um membro que tem
// impedimento (suspensão, indisponibilidade, dia seguido, outra função…).
// Uso: const { confirmar, dialogo } = useConfirmacaoRestricoes();
//      await garantirAtribuicoesValidas(..., { confirmar });   // dentro da mutation
//      {dialogo}                                               // no JSX do componente

import { useCallback, useRef, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type {
  ConfirmarRestricoes,
  ProblemaAtribuicao,
} from "@/biblioteca/validacao-atribuicao";

export function useConfirmacaoRestricoes(): {
  confirmar: ConfirmarRestricoes;
  dialogo: ReactNode;
} {
  const [problemas, setProblemas] = useState<ProblemaAtribuicao[] | null>(null);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const confirmar = useCallback<ConfirmarRestricoes>((lista) => {
    // Pergunta anterior sem resposta (não deveria acontecer): conta como "não".
    resolverRef.current?.(false);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setProblemas(lista);
    });
  }, []);

  const responder = useCallback((ok: boolean) => {
    const r = resolverRef.current;
    resolverRef.current = null;
    setProblemas(null);
    r?.(ok);
  }, []);

  const umMembro =
    !!problemas && new Set(problemas.map((p) => p.membro_id)).size === 1;
  const primeiro = problemas?.[0];

  const dialogo = (
    <AlertDialog
      open={!!problemas}
      onOpenChange={(aberto) => {
        if (!aberto) responder(false);
      }}
    >
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0" />
            {umMembro && primeiro?.membroNome
              ? `${primeiro.membroNome} tem um impedimento`
              : "Há impedimentos para esta escalação"}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm text-muted-foreground">
              <ul className="space-y-2 text-left">
                {(problemas ?? []).map((p, i) => (
                  <li
                    key={i}
                    className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
                  >
                    <span className="font-medium">
                      {p.membroNome ?? "Membro"}
                    </span>
                    {p.funcaoNome ? (
                      <>
                        {" "}
                        em <span className="font-medium">{p.funcaoNome}</span>
                      </>
                    ) : null}
                    {": "}
                    {p.explicacao ?? p.texto}
                  </li>
                ))}
              </ul>
              <p>
                Você tem ciência{" "}
                {problemas && problemas.length > 1
                  ? "desses motivos"
                  : "desse motivo"}{" "}
                e quer escalar mesmo assim?
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => responder(false)}>
            Não escalar
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => responder(true)}>
            Estou ciente, escalar assim mesmo
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { confirmar, dialogo };
}
