// ═══════════════════════════════════════════════════════════════════════════════
// Critério de formação das Missas Solenes.
//
// Só pode ser escalado numa Missa Solene quem teve presença CONFIRMADA pela
// coordenação (presencas_eventos.presente = true) na última formação.
//
// "Última formação" = o evento mais recente de Formações do tipo "formacao",
// ativo, já realizado (data_inicio <= agora), que NÃO é o evento automático de
// uma escala (escala_id nulo) e que já teve a presença registrada (pelo menos
// um presente). Uma formação recém-realizada cuja chamada ainda não foi feita
// não zera a lista: vale a anterior até a coordenação marcar as presenças.
// ═══════════════════════════════════════════════════════════════════════════════

export type EventoFormacao = {
  id: string;
  titulo: string;
  tipo: string;
  data_inicio: string;
  ativo?: boolean | null;
  escala_id?: string | null;
};

export type PresencaFormacao = {
  evento_id: string;
  membro_id: string;
  presente: boolean | null;
};

export type UltimaFormacao = {
  id: string;
  titulo: string;
  data_inicio: string;
  /** Membros com presença confirmada pela coordenação. */
  presentes: string[];
};

/** Escolhe a última formação com presença registrada (lógica pura). */
export function escolherUltimaFormacao(
  eventos: readonly EventoFormacao[],
  presencas: readonly PresencaFormacao[],
  agora: Date = new Date(),
): UltimaFormacao | null {
  const limite = agora.toISOString();
  const candidatos = eventos
    .filter(
      (e) =>
        e.tipo === "formacao" &&
        e.ativo !== false &&
        !e.escala_id &&
        e.data_inicio <= limite,
    )
    .sort((a, b) => b.data_inicio.localeCompare(a.data_inicio));
  for (const ev of candidatos) {
    const presentes = [
      ...new Set(
        presencas
          .filter((p) => p.evento_id === ev.id && p.presente === true)
          .map((p) => p.membro_id),
      ),
    ];
    if (presentes.length > 0) {
      return {
        id: ev.id,
        titulo: ev.titulo,
        data_inicio: ev.data_inicio,
        presentes,
      };
    }
  }
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cliente = any;

/** Erro de "função não existe" (RPC ainda não aplicada no banco). */
function rpcAusente(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === "PGRST202" ||
    err.code === "42883" ||
    /could not find the function|does not exist/i.test(err.message ?? "")
  );
}

/**
 * Lê do banco a última formação com presença confirmada. null = nenhuma registrada.
 *
 * Usa a RPC formacao_ultima_confirmada_presentes (lista de presença confirmada pela
 * coordenação em Formações) quando existe no banco; senão, cai na regra
 * "última formação já realizada com pelo menos um presente".
 */
export async function buscarUltimaFormacao(
  client: Cliente,
  paroquiaId: string,
  agora: Date = new Date(),
): Promise<UltimaFormacao | null> {
  const rpc = await client.rpc("formacao_ultima_confirmada_presentes", {
    p_paroquia_id: paroquiaId,
  });
  if (!rpc.error) {
    const linhas = (rpc.data ?? []) as {
      evento_id: string;
      membro_id: string;
    }[];
    if (linhas.length === 0) return null;
    const eventoId = linhas[0].evento_id;
    const { data: ev } = await client
      .from("formacoes_eventos")
      .select("id, titulo, data_inicio")
      .eq("id", eventoId)
      .maybeSingle();
    return {
      id: eventoId,
      titulo: ev?.titulo ?? "Formação",
      data_inicio: ev?.data_inicio ?? "",
      presentes: [
        ...new Set(
          linhas
            .filter((l) => l.evento_id === eventoId)
            .map((l) => l.membro_id),
        ),
      ],
    };
  }
  if (!rpcAusente(rpc.error))
    throw new Error(`Última formação: ${rpc.error.message}`);

  const { data: eventos, error } = await client
    .from("formacoes_eventos")
    .select("id, titulo, tipo, data_inicio, ativo, escala_id")
    .eq("paroquia_id", paroquiaId)
    .eq("tipo", "formacao")
    .eq("ativo", true)
    .is("escala_id", null)
    .lte("data_inicio", agora.toISOString())
    .order("data_inicio", { ascending: false })
    .limit(10);
  if (error) throw new Error(`Última formação: ${error.message}`);
  const evs = (eventos ?? []) as EventoFormacao[];
  if (evs.length === 0) return null;
  const { data: presencas, error: errP } = await client
    .from("presencas_eventos")
    .select("evento_id, membro_id, presente")
    .in(
      "evento_id",
      evs.map((e) => e.id),
    )
    .eq("presente", true);
  if (errP) throw new Error(`Presenças da última formação: ${errP.message}`);
  return escolherUltimaFormacao(
    evs,
    (presencas ?? []) as PresencaFormacao[],
    agora,
  );
}
