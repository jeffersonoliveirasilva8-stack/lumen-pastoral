import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  buscarUltimaFormacao,
  type UltimaFormacao,
} from "@/biblioteca/formacao-solene";

/**
 * Última formação com presença confirmada (critério das Missas Solenes).
 * data = null → nenhuma formação com presença registrada (critério não se aplica).
 */
export function useUltimaFormacao(paroquiaId: string | null | undefined) {
  return useQuery<UltimaFormacao | null>({
    queryKey: ["ultima-formacao-solene", paroquiaId],
    enabled: !!paroquiaId,
    staleTime: 60_000,
    queryFn: () => buscarUltimaFormacao(supabase, paroquiaId!),
  });
}

/** Conjunto de aptos para passar ao motor (undefined = critério desligado). */
export function aptosDaFormacao(
  f: UltimaFormacao | null | undefined,
): Set<string> | undefined {
  return f ? new Set(f.presentes) : undefined;
}
