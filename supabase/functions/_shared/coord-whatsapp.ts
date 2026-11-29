// Avisos de WhatsApp para a COORDENAÇÃO pelo fluxo central
//
// Antes: notificar-whatsapp mandava um único texto para um número fixo via
// CallMeBot (CALLMEBOT_PHONE). Agora cada coordenador, vice-coordenador e
// administrador da paróquia recebe a mensagem individualmente pelo mesmo
// caminho dos membros:
//
//   enviarWhatsApp()  (whatsapp-service.ts)
//     → _pode_enviar_whatsapp  (ativo + conta_ativada + opt-in + telefone + dedup)
//     → whatsapp_sends 'pending'
//     → provider.send()        (NotificationSrvProvider em produção)
//     → whatsapp_sends sent/failed/unknown
//
// Regras:
//   - Destinatários: membros da paróquia com tipo_acesso em
//     ('coordenador','vice','administrador') e ativo=true — o mesmo critério
//     já usado nos pushes à coordenação (migration 161 e notificar-whatsapp).
//   - Uma mensagem por pessoa: deduplicado por membro_id e também por
//     telefone normalizado (dois cadastros com o mesmo número recebem 1 só).
//   - Quem gerou o evento não recebe aviso sobre a própria ação.
//   - Consentimento/telefone/conta são revalidados pelo gate no banco; o
//     pré-filtro aqui só evita chamadas inúteis.

import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { IWhatsAppProvider } from "./whatsapp-provider.ts";
import { enviarWhatsApp } from "./whatsapp-service.ts";
import {
  type EventoTipo,
  renderMensagem,
  type TemplateContext,
} from "./whatsapp-contracts.ts";

export const TIPOS_ACESSO_COORDENACAO = ["coordenador", "vice", "administrador"] as const;

export type CoordenadorRow = {
  id: string;
  nome: string | null;
  whatsapp_telefone: string | null;
  whatsapp_opt_in: boolean | null;
  conta_ativada?: boolean | null;
};

export type ResultadoCoordenador = {
  membro_id: string;
  enviado: boolean;
  pulado: boolean;
  motivo?: string;
};

export type ResumoCoordenacao = {
  destinatarios: number;
  enviados: number;
  pulados: number;
  falhas: number;
  resultados: ResultadoCoordenador[];
};

/** Só dígitos — mesma normalização de atualizar_consentimento_whatsapp. */
export function normalizarTelefone(tel: string | null | undefined): string {
  return (tel ?? "").replace(/\D/g, "");
}

/**
 * Filtra e deduplica os candidatos:
 *   - exclui quem gerou o evento (excluirMembroIds)
 *   - exige opt-in e telefone com 8–15 dígitos (pré-filtro; o gate revalida)
 *   - uma entrada por membro_id e por telefone normalizado
 * Ordem estável (a da consulta) para o resultado ser previsível.
 */
export function selecionarDestinatarios(
  rows: CoordenadorRow[],
  excluirMembroIds: string[] = [],
): CoordenadorRow[] {
  const excluir = new Set(excluirMembroIds.filter(Boolean));
  const vistosId = new Set<string>();
  const vistosTel = new Set<string>();
  const out: CoordenadorRow[] = [];
  for (const r of rows) {
    if (!r?.id || excluir.has(r.id) || vistosId.has(r.id)) continue;
    if (r.whatsapp_opt_in !== true) continue;
    if (r.conta_ativada === false) continue;
    const tel = normalizarTelefone(r.whatsapp_telefone);
    if (tel.length < 8 || tel.length > 15) continue;
    if (vistosTel.has(tel)) continue;
    vistosId.add(r.id);
    vistosTel.add(tel);
    out.push(r);
  }
  return out;
}

/**
 * UUID determinístico a partir de partes (SHA-256 → formato UUID v4-like).
 * Usado como evento_ref_id quando o evento não tem um objeto único próprio
 * (ex.: voluntário X na substituição Y), para o dedup de whatsapp_sends
 * funcionar por par e não só pelo primeiro voluntário.
 */
export async function uuidDeterministico(...partes: string[]): Promise<string> {
  const buf = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(partes.join("|"))),
  );
  buf[6] = (buf[6] & 0x0f) | 0x40;
  buf[8] = (buf[8] & 0x3f) | 0x80;
  const h = Array.from(buf.slice(0, 16)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export type NotificarCoordenacaoInput = {
  paroquiaId: string;
  eventoTipo: EventoTipo;
  eventoRefId: string;
  /** Contexto sem nome_coordenador — preenchido por destinatário. */
  contexto: Record<string, unknown>;
  excluirMembroIds?: string[];
};

/** Busca coordenação da paróquia e envia individualmente pelo fluxo central. */
export async function notificarCoordenacaoWhatsApp(
  supabase: SupabaseClient,
  provider: IWhatsAppProvider,
  input: NotificarCoordenacaoInput,
): Promise<ResumoCoordenacao> {
  const { data, error } = await supabase
    .from("membros")
    .select("id, nome, whatsapp_telefone, whatsapp_opt_in, conta_ativada")
    .eq("paroquia_id", input.paroquiaId)
    .eq("ativo", true)
    .in("tipo_acesso", [...TIPOS_ACESSO_COORDENACAO])
    .order("id");

  if (error) {
    console.error("[coord-whatsapp] Erro ao buscar coordenação:", error.message);
    return { destinatarios: 0, enviados: 0, pulados: 0, falhas: 1, resultados: [] };
  }

  const destinatarios = selecionarDestinatarios(
    (data ?? []) as CoordenadorRow[],
    input.excluirMembroIds,
  );

  const resumo: ResumoCoordenacao = {
    destinatarios: destinatarios.length,
    enviados: 0,
    pulados: 0,
    falhas: 0,
    resultados: [],
  };

  for (const d of destinatarios) {
    const ctx = {
      ...input.contexto,
      nome_coordenador: primeiroNome(d.nome),
    } as unknown as TemplateContext;

    let mensagem: string;
    try {
      mensagem = renderMensagem(input.eventoTipo, ctx);
    } catch (err) {
      resumo.falhas++;
      resumo.resultados.push({ membro_id: d.id, enviado: false, pulado: false, motivo: "render: " + String(err) });
      continue;
    }

    const r = await enviarWhatsApp(supabase, provider, {
      membroId: d.id,
      paroquiaId: input.paroquiaId,
      eventoTipo: input.eventoTipo,
      eventoRefId: input.eventoRefId,
      mensagem,
    });

    if (r.enviado) resumo.enviados++;
    else if (r.pulado) resumo.pulados++;
    else resumo.falhas++;

    resumo.resultados.push({
      membro_id: d.id,
      enviado: r.enviado,
      pulado: !r.enviado && r.pulado,
      ...(r.enviado ? {} : { motivo: r.motivo }),
    });
  }

  return resumo;
}

function primeiroNome(nome: string | null | undefined): string {
  const n = (nome ?? "").trim();
  return n ? n.split(/\s+/)[0] : "Coordenação";
}
