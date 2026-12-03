// Edge Function — send-email v2
// E-mails transacionais para o Portal do Servidor Lumen Pastoral.
//
// POST /functions/v1/send-email
// Body: { template: string, to: string, nome?: string, paroquia?: string }
//
// Templates:
//   "ativacao_conta"   — membro aprovado + magic link para criar senha
//   "reenvio_ativacao" — reenvio do link de ativação a pedido
//   "reset_senha"      — redefinição de senha (iniciada pelo admin)
//   "boas_vindas"      — confirmação de cadastro completo
//
// Secrets (supabase secrets set ...):
//   RESEND_API_KEY — chave do Resend (resend.com)
//   SITE_URL       — URL base (ex: https://seuprojeto.com.br)
//   EMAIL_FROM     — remetente (ex: "Portal <noreply@paroquia.com.br>")

// @ts-ignore — import de URL válido no runtime Deno
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { comRetry } from "../_shared/retry-http.ts";

const CORS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-email-secret",
};

// ─── Utilitários de MFA ───────────────────────────────────────────────────────

function generateMfaCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1_000_000).padStart(6, "0");
}

async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── HTML-safe para conteúdo dinâmico ──────────────────────────────────────────
// Usa Unicode escapes nos padrões de regex: seguro independente do encoding do
// arquivo-fonte. Converte acentos para entidades HTML (pure ASCII no output).

function htmlSafe(s: string): string {
  if (!s) return "";
  return s
    .replace(/&/g,        "&amp;")
    .replace(/</g,        "&lt;")
    .replace(/>/g,        "&gt;")
    .replace(/"/g,        "&quot;")
    .replace(/'/g,        "&#39;")
    // Vogais minúsculas com acento (Latin-1 Supplement)
    .replace(/[à]/g, "&agrave;").replace(/[á]/g, "&aacute;")
    .replace(/[â]/g, "&acirc;") .replace(/[ã]/g, "&atilde;")
    .replace(/[ä]/g, "&auml;")
    .replace(/[è]/g, "&egrave;").replace(/[é]/g, "&eacute;")
    .replace(/[ê]/g, "&ecirc;") .replace(/[ë]/g, "&euml;")
    .replace(/[ì]/g, "&igrave;").replace(/[í]/g, "&iacute;")
    .replace(/[î]/g, "&icirc;")
    .replace(/[ò]/g, "&ograve;").replace(/[ó]/g, "&oacute;")
    .replace(/[ô]/g, "&ocirc;") .replace(/[õ]/g, "&otilde;")
    .replace(/[ù]/g, "&ugrave;").replace(/[ú]/g, "&uacute;")
    .replace(/[û]/g, "&ucirc;")
    .replace(/[ç]/g, "&ccedil;")
    // Maiúsculas com acento
    .replace(/[À]/g, "&Agrave;").replace(/[Á]/g, "&Aacute;")
    .replace(/[Â]/g, "&Acirc;") .replace(/[Ã]/g, "&Atilde;")
    .replace(/[Ç]/g, "&Ccedil;").replace(/[É]/g, "&Eacute;")
    .replace(/[Ê]/g, "&Ecirc;") .replace(/[Í]/g, "&Iacute;")
    .replace(/[Ó]/g, "&Oacute;").replace(/[Ô]/g, "&Ocirc;")
    .replace(/[Õ]/g, "&Otilde;").replace(/[Ú]/g, "&Uacute;");
}

// ─── Layout base ──────────────────────────────────────────────────────────────
// Paróquia em destaque no cabeçalho; "via Lumen Pastoral" como plataforma.
// Todo texto estático usa entidades HTML — não depende de charset do servidor.

function baseLayout(paroquia: string, body: string, siteUrl: string): string {
  const sp = htmlSafe(paroquia);
  const su = htmlSafe(siteUrl);
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Portal do Servidor</title>
  <style>
    body    { margin:0; padding:0; background:#f0efe9; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif; color:#333; -webkit-font-smoothing:antialiased; }
    .wrap   { max-width:560px; margin:32px auto; padding:0 12px 40px; }
    .card   { background:#fff; border-radius:12px; overflow:hidden; box-shadow:0 2px 8px rgba(0,0,0,0.07); }
    .hd     { background:#1a1a2e; padding:24px 32px 20px; text-align:center; }
    .hd-par { font-size:20px; font-weight:700; color:#f5c842; letter-spacing:-0.3px; margin:0; line-height:1.25; }
    .hd-sub { font-size:11px; color:rgba(255,255,255,0.5); margin:5px 0 0; letter-spacing:0.12em; text-transform:uppercase; }
    .bd     { padding:32px 36px; }
    h1      { font-size:20px; font-weight:700; color:#111; margin:0 0 16px; line-height:1.3; }
    p       { font-size:15px; color:#555; line-height:1.7; margin:0 0 16px; }
    .hi     { color:#111; font-weight:600; }
    .bw     { text-align:center; margin:26px 0; }
    a.btn   { display:inline-block; background:#1a1a2e; color:#fff !important; text-decoration:none !important; font-weight:600; font-size:15px; padding:13px 32px; border-radius:8px; }
    hr      { border:none; border-top:1px solid #eee; margin:20px 0; }
    .urlbox { background:#f7f6f2; border:1px solid #e4e3dd; border-radius:6px; padding:10px 13px; font-size:12px; color:#666; word-break:break-all; line-height:1.55; }
    .note   { font-size:13px; color:#888; line-height:1.6; }
    ul.feat { font-size:14px; color:#555; line-height:1.9; margin:0 0 16px; padding-left:20px; }
    .ft     { text-align:center; padding:16px 12px 8px; font-size:11.5px; color:#aaa; line-height:1.8; }
    .ft a   { color:#aaa; text-decoration:underline; }
    @media only screen and (max-width:540px){
      .bd { padding:22px 20px !important; }
      .hd { padding:20px !important; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="hd">
        <p class="hd-par">${sp}</p>
        <p class="hd-sub">Portal do Servidor &middot; Lumen Pastoral</p>
      </div>
      <div class="bd">
        ${body}
      </div>
    </div>
    <div class="ft">
      ${sp} &mdash; Portal do Servidor via Lumen Pastoral<br/>
      Este &eacute; um e-mail autom&aacute;tico &mdash; n&atilde;o responda a esta mensagem.<br/>
      Se voc&ecirc; n&atilde;o solicitou esta a&ccedil;&atilde;o, ignore este e-mail com seguran&ccedil;a.<br/>
      <a href="${su}">${su}</a>
    </div>
  </div>
</body>
</html>`;
}

// ─── Templates ────────────────────────────────────────────────────────────────

function tAtivacaoConta(nome: string, paroquia: string, link: string, siteUrl: string): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const body = `
    <h1>Sua conta foi aprovada! &#127881;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Temos uma &oacute;tima not&iacute;cia: sua solicita&ccedil;&atilde;o para servir como
      servidor(a) na <span class="hi">${sp}</span> foi <strong>aprovada</strong>.
      Que alegria t&ecirc;-lo(a) conosco!
    </p>
    <p>Para come&ccedil;ar, clique no bot&atilde;o abaixo e crie sua senha de acesso:</p>
    <div class="bw"><a href="${link}" class="btn">Criar minha senha &rarr;</a></div>
    <p class="note">
      &#9888;&#65039;&nbsp; Este link &eacute; v&aacute;lido por <strong>24 horas</strong>
      e pode ser usado apenas uma vez. Ap&oacute;s criar a senha, voc&ecirc; ser&aacute;
      direcionado(a) para concluir seu cadastro.
    </p>
    <hr/>
    <p class="note">Se o bot&atilde;o n&atilde;o funcionar, copie e cole o endere&ccedil;o abaixo no navegador:</p>
    <div class="urlbox">${link}</div>
    <hr/>
    <p class="note">Se voc&ecirc; n&atilde;o solicitou acesso a este portal, ignore este e-mail.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tReenvioAtivacao(nome: string, paroquia: string, link: string, siteUrl: string): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const body = `
    <h1>Novo link de ativa&ccedil;&atilde;o</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      A pedido, enviamos um novo link de ativa&ccedil;&atilde;o para sua conta
      no portal da <span class="hi">${sp}</span>.
    </p>
    <p>Clique no bot&atilde;o abaixo para criar sua senha de acesso:</p>
    <div class="bw"><a href="${link}" class="btn">Criar minha senha &rarr;</a></div>
    <p class="note">
      &#9888;&#65039;&nbsp; Este link &eacute; v&aacute;lido por <strong>24 horas</strong>
      e pode ser usado apenas uma vez.
    </p>
    <hr/>
    <p class="note">Se o bot&atilde;o n&atilde;o funcionar, copie e cole o endere&ccedil;o abaixo no navegador:</p>
    <div class="urlbox">${link}</div>
    <hr/>
    <p class="note">
      Se voc&ecirc; n&atilde;o solicitou este reenvio, entre em contato com a
      coordena&ccedil;&atilde;o da sua par&oacute;quia.
    </p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tResetSenha(nome: string, paroquia: string, link: string, siteUrl: string): string {
  const sn = htmlSafe(nome) || "servidor(a)";
  const sp = htmlSafe(paroquia);
  const body = `
    <h1>Redefini&ccedil;&atilde;o de senha</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Recebemos uma solicita&ccedil;&atilde;o para redefinir a senha da sua conta
      no portal${sp ? ` da <span class="hi">${sp}</span>` : ""}.
      Se foi voc&ecirc;, clique no bot&atilde;o abaixo:
    </p>
    <div class="bw"><a href="${link}" class="btn">Criar nova senha &rarr;</a></div>
    <p class="note">
      &#9888;&#65039;&nbsp; Este link &eacute; v&aacute;lido por <strong>1 hora</strong>
      e pode ser usado apenas uma vez.
    </p>
    <hr/>
    <p class="note">Se o bot&atilde;o n&atilde;o funcionar, copie e cole o endere&ccedil;o abaixo no navegador:</p>
    <div class="urlbox">${link}</div>
    <hr/>
    <p class="note">
      Se voc&ecirc; n&atilde;o solicitou a redefini&ccedil;&atilde;o de senha,
      sua conta permanece segura &mdash; ignore este e-mail.
    </p>`;
  return baseLayout(paroquia || "Portal do Servidor", body, siteUrl);
}

function tMfaAdminCode(nome: string, paroquia: string, code: string, siteUrl: string): string {
  const sn = htmlSafe(nome) || "Administrador";
  const sp = htmlSafe(paroquia);
  const body = `
    <h1>C&oacute;digo de verifica&ccedil;&atilde;o</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Use o c&oacute;digo abaixo para concluir seu acesso ao painel da
      <span class="hi">${sp || "pastoral"}</span>.
    </p>
    <div style="text-align:center;margin:28px 0;">
      <div style="display:inline-block;background:#f7f6f2;border:2px solid #e4e3dd;border-radius:12px;
                  padding:16px 36px;font-size:36px;font-weight:900;letter-spacing:0.28em;
                  color:#1a1a2e;font-family:'Courier New',monospace;">
        ${htmlSafe(code)}
      </div>
    </div>
    <p class="note" style="text-align:center;">
      &#9888;&#65039;&nbsp; Este c&oacute;digo &eacute; v&aacute;lido por <strong>10 minutos</strong>
      e pode ser usado apenas uma vez.
    </p>
    <hr/>
    <p class="note">
      Se voc&ecirc; n&atilde;o solicitou este c&oacute;digo, sua conta pode estar em risco.
      Altere sua senha imediatamente e entre em contato com o administrador do sistema.
    </p>`;
  return baseLayout(paroquia || "Lumen Pastoral", body, siteUrl);
}

function tEscalaAtribuida(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, ministerioNome: string, siteUrl: string): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(escalaTitulo);
  const sm = htmlSafe(ministerioNome);
  let dataFormatada = escalaData;
  try {
    const [y, mo, d] = escalaData.split("-").map(Number);
    const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
    dataFormatada = `${d} de ${MESES[mo - 1]} de ${y}`;
  } catch { /* mantém formato original se falhar */ }
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Voc&ecirc; foi escalado(a)! &#9997;&#65039;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Voc&ecirc; foi adicionado(a) &agrave; escala de servi&ccedil;o da
      <span class="hi">${sp}</span>.
    </p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFormatada}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Minist&eacute;rio</td><td style="padding:6px 0;font-weight:600;color:#111;">${sm}</td></tr>
    </table>
    <p>Acesse o portal para confirmar sua presen&ccedil;a ou registrar uma indisponibilidade:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>
    <p class="note">Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o da ${sp}.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tBoasVindas(nome: string, paroquia: string, siteUrl: string): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Bem-vindo(a) ao portal! &#128591;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Seu cadastro na <span class="hi">${sp}</span> foi conclu&iacute;do com sucesso.
      Voc&ecirc; j&aacute; pode acessar o Portal do Servidor.
    </p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>
    <p>No portal voc&ecirc; pode:</p>
    <ul class="feat">
      <li>Verificar e confirmar suas escalas de servi&ccedil;o</li>
      <li>Registrar indisponibilidades com anteced&ecirc;ncia</li>
      <li>Acompanhar comunicados da coordena&ccedil;&atilde;o</li>
      <li>Atualizar seus dados de contato</li>
    </ul>
    <p class="note">Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o da ${sp}.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tLembretePresencaCoord(paroquia: string, escalaTitulo: string, escalaData: string, escalaHora: string, pendentes: number, total: number, siteUrl: string): string {
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(escalaTitulo);
  const hora = escalaHora ? ` &agrave;s ${htmlSafe(escalaHora)}` : "";
  const escalasUrl = `${siteUrl}/escalas`;
  const body = `
    <h1>Presen&ccedil;as pendentes &#128221;</h1>
    <p>A escala <span class="hi">${st}</span> da <span class="hi">${sp}</span>
       (${htmlSafe(escalaData)}${hora}) j&aacute; aconteceu e ainda h&aacute;
       <span class="hi">${pendentes} de ${total} membro(s)</span> sem confirma&ccedil;&atilde;o
       de presen&ccedil;a.</p>
    <p>Por favor, registre as presen&ccedil;as o quanto antes para manter o hist&oacute;rico da escala atualizado.</p>
    <div class="bw"><a href="${escalasUrl}" class="btn">Registrar presen&ccedil;as &rarr;</a></div>
    <p class="note">Este lembrete foi enviado automaticamente pelo Lumen Pastoral.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tLembretePresencaAdmin(paroquia: string, escalaTitulo: string, escalaData: string, pendentes: number, total: number, siteUrl: string): string {
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(escalaTitulo);
  const escalasUrl = `${siteUrl}/escalas`;
  const body = `
    <h1>Aten&ccedil;&atilde;o: presen&ccedil;as n&atilde;o registradas &#9888;&#65039;</h1>
    <p>J&aacute; faz 2 dias que a escala <span class="hi">${st}</span>
       (${htmlSafe(escalaData)}) foi realizada e ainda h&aacute;
       <span class="hi">${pendentes} de ${total} membro(s)</span>
       sem confirma&ccedil;&atilde;o de presen&ccedil;a na <span class="hi">${sp}</span>.</p>
    <p>Por favor, verifique com o coordenador respons&aacute;vel e registre as presen&ccedil;as para n&atilde;o prejudicar o hist&oacute;rico e a pontua&ccedil;&atilde;o dos membros.</p>
    <div class="bw"><a href="${escalasUrl}" class="btn">Ver escalas &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tEscalaPublicada(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, escalaHora: string, ministerioNome: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo); const sm = htmlSafe(ministerioNome);
  const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  let dataFmt = escalaData; let diaSemana = "";
  try {
    const [y,mo,d] = escalaData.split("-").map(Number);
    const dt = new Date(y, mo-1, d);
    const DIAS = ["domingo","segunda-feira","ter&ccedil;a-feira","quarta-feira","quinta-feira","sexta-feira","s&aacute;bado"];
    diaSemana = DIAS[dt.getDay()];
    dataFmt = `${d} de ${MESES[mo-1]} de ${y}`;
  } catch{/**/}
  const horaFmt = escalaHora ? `, &agrave;s <strong>${htmlSafe(escalaHora)}</strong>` : "";
  const portalUrl = `${siteUrl}/portal-membro/escalas`;
  const body = `
    <h1>Voc&ecirc; foi escalado(a)! &#127775;</h1>
    <p>Ol&aacute;, <strong>${sn}</strong>! A coordena&ccedil;&atilde;o da <span class="hi">${sp}</span> acabou de publicar uma escala com a sua participa&ccedil;&atilde;o.</p>
    <div style="background:#f7f6f2;border-radius:10px;padding:20px 24px;margin:20px 0;">
      <p style="margin:0 0 14px;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:.08em;font-weight:600;">Detalhes da escala</p>
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;width:90px;">Celebra&ccedil;&atilde;o</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;font-weight:700;color:#111;font-size:15px;">${st}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;">Data</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#333;font-size:14px;">${diaSemana ? diaSemana + ", " : ""}${dataFmt}${horaFmt}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;color:#888;font-size:13px;">Sua fun&ccedil;&atilde;o</td>
          <td style="padding:7px 0;font-weight:700;color:#1a1a2e;font-size:15px;">${sm}</td>
        </tr>
      </table>
    </div>
    <p>Por favor, <strong>confirme sua presen&ccedil;a</strong> o quanto antes para que a coordena&ccedil;&atilde;o possa planejar a celebra&ccedil;&atilde;o:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">&#10003;&nbsp; Confirmar presen&ccedil;a</a></div>
    <p class="note">Se n&atilde;o puder comparecer, registre uma solicita&ccedil;&atilde;o de substitui&ccedil;&atilde;o com anteced&ecirc;ncia pelo portal. D&uacute;vidas? Entre em contato com a coordena&ccedil;&atilde;o da <span style="font-weight:600">${sp}</span>.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tEscalaCancelada(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, escalaHora: string, ministerioNome: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo); const sf = htmlSafe(ministerioNome);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const horaFmt = escalaHora ? ` &agrave;s ${htmlSafe(escalaHora)}` : "";
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Escala cancelada &#10060;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Informamos que a escala abaixo foi <strong>cancelada</strong> pela coordena&ccedil;&atilde;o da <span class="hi">${sp}</span>.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFmt}${horaFmt}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td><td style="padding:6px 0;font-weight:600;color:#111;">${sf}</td></tr>
    </table>
    <p>Voc&ecirc; <strong>n&atilde;o precisa comparecer</strong> nesta data. Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o.</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tEscalaAlterada(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, escalaHora: string, ministerioNome: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo); const sm = htmlSafe(ministerioNome);
  const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  let dataFmt = escalaData; let diaSemana = "";
  try {
    const [y,mo,d] = escalaData.split("-").map(Number);
    const dt = new Date(y, mo-1, d);
    const DIAS = ["domingo","segunda-feira","ter&ccedil;a-feira","quarta-feira","quinta-feira","sexta-feira","s&aacute;bado"];
    diaSemana = DIAS[dt.getDay()];
    dataFmt = `${d} de ${MESES[mo-1]} de ${y}`;
  } catch{/**/}
  const horaFmt = escalaHora ? `, &agrave;s <strong>${htmlSafe(escalaHora)}</strong>` : "";
  const portalUrl = `${siteUrl}/portal-membro/escalas`;
  const body = `
    <h1>Escala atualizada &#128338;</h1>
    <p>Ol&aacute;, <strong>${sn}</strong>! A coordena&ccedil;&atilde;o da <span class="hi">${sp}</span> realizou altera&ccedil;&otilde;es em uma escala da qual voc&ecirc; faz parte.</p>
    <div style="background:#f7f6f2;border-radius:10px;padding:20px 24px;margin:20px 0;">
      <p style="margin:0 0 14px;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:.08em;font-weight:600;">Informa&ccedil;&otilde;es atualizadas</p>
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;width:90px;">Celebra&ccedil;&atilde;o</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;font-weight:700;color:#111;font-size:15px;">${st}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;">Data</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#333;font-size:14px;">${diaSemana ? diaSemana + ", " : ""}${dataFmt}${horaFmt}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;color:#888;font-size:13px;">Sua fun&ccedil;&atilde;o</td>
          <td style="padding:7px 0;font-weight:700;color:#1a1a2e;font-size:15px;">${sm}</td>
        </tr>
      </table>
    </div>
    <p>Verifique os novos detalhes no portal antes da data da celebra&ccedil;&atilde;o:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Ver minha escala &rarr;</a></div>
    <p class="note">Se tiver d&uacute;vidas sobre a altera&ccedil;&atilde;o, entre em contato com a coordena&ccedil;&atilde;o da <span style="font-weight:600">${sp}</span>.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tEscalaResumoPeriodo(
  nome: string,
  paroquia: string,
  acao: string,
  escalasItems: Array<{ titulo: string; data: string; hora: string; ministerioNome: string }>,
  siteUrl: string,
): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  const DIAS  = ["domingo","segunda-feira","ter&ccedil;a-feira","quarta-feira","quinta-feira","sexta-feira","s&aacute;bado"];
  const linhas = escalasItems.map((e) => {
    const st = htmlSafe(e.titulo);
    const sm = htmlSafe(e.ministerioNome);
    let dataFmt = htmlSafe(e.data);
    try {
      const [y, mo, d] = e.data.split("-").map(Number);
      const dt = new Date(y, mo - 1, d);
      dataFmt = `${DIAS[dt.getDay()]}, ${d} de ${MESES[mo - 1]}`;
    } catch {/**/}
    const horaFmt = e.hora ? ` &agrave;s ${htmlSafe(e.hora)}` : "";
    return `<tr style="border-bottom:1px solid #eee;">
      <td style="padding:10px 8px 10px 0;font-size:14px;font-weight:600;color:#111;vertical-align:top;">${st}</td>
      <td style="padding:10px 8px;font-size:13px;color:#555;vertical-align:top;white-space:nowrap;">${dataFmt}${horaFmt}</td>
      <td style="padding:10px 0 10px 8px;font-size:13px;font-weight:700;color:#1a1a2e;vertical-align:top;">${sm}</td>
    </tr>`;
  }).join("");
  const isCancel = acao === "cancelada";
  const portalUrl = `${siteUrl}/portal-membro/escalas`;
  const titulo = isCancel
    ? "Escalas canceladas &#10060;"
    : "Voc&ecirc; foi escalado(a) &#127775;";
  const intro = isCancel
    ? `As seguintes escalas foram <strong>canceladas</strong> pela coordena&ccedil;&atilde;o da <span class="hi">${sp}</span>:`
    : `A coordena&ccedil;&atilde;o da <span class="hi">${sp}</span> publicou escalas com a sua participa&ccedil;&atilde;o:`;
  const cta = isCancel
    ? `<p>Voc&ecirc; <strong>n&atilde;o precisa comparecer</strong> nas datas acima. Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o.</p>`
    : `<p>Por favor, <strong>confirme sua presen&ccedil;a</strong> em cada escala o quanto antes:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">&#10003;&nbsp; Ver escalas</a></div>`;
  const body = `
    <h1>${titulo}</h1>
    <p>Ol&aacute;, <strong>${sn}</strong>! ${intro}</p>
    <div style="background:#f7f6f2;border-radius:10px;padding:20px 24px;margin:20px 0;overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;min-width:280px;">
        <thead>
          <tr>
            <th style="padding:0 8px 8px 0;font-size:11px;color:#888;text-align:left;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Escala</th>
            <th style="padding:0 8px 8px;font-size:11px;color:#888;text-align:left;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Data</th>
            <th style="padding:0 0 8px 8px;font-size:11px;color:#888;text-align:left;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Fun&ccedil;&atilde;o</th>
          </tr>
        </thead>
        <tbody>${linhas}</tbody>
      </table>
    </div>
    ${cta}
    <p class="note">Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o da <span style="font-weight:600">${sp}</span>.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tRegistroPresencaMembro(
  nome: string,
  paroquia: string,
  escalaTitulo: string,
  escalaData: string,
  escalaHora: string,
  ministerioNome: string,
  status: string,
  justificativa: string,
  siteUrl: string,
): string {
  const sn = htmlSafe(nome);
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(escalaTitulo);
  const sm = htmlSafe(ministerioNome);
  const sj = htmlSafe(justificativa);
  const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  const DIAS  = ["domingo","segunda-feira","ter&ccedil;a-feira","quarta-feira","quinta-feira","sexta-feira","s&aacute;bado"];
  let dataFmt = htmlSafe(escalaData);
  try {
    const [y, mo, d] = escalaData.split("-").map(Number);
    const dt = new Date(y, mo - 1, d);
    dataFmt = `${DIAS[dt.getDay()]}, ${d} de ${MESES[mo - 1]} de ${y}`;
  } catch {/**/}
  const horaFmt = escalaHora ? ` &agrave;s ${htmlSafe(escalaHora)}` : "";
  const statusMap: Record<string, { icon: string; label: string; cor: string }> = {
    presente:   { icon: "&#9989;",  label: "Presente",   cor: "#059669" },
    atrasado:   { icon: "&#9201;",  label: "Atrasado(a)", cor: "#d97706" },
    justificou: { icon: "&#128221;", label: "Justificativa registrada", cor: "#2563eb" },
    faltou:     { icon: "&#10060;",  label: "Ausente",    cor: "#dc2626" },
  };
  const s = statusMap[status] ?? { icon: "&#8226;", label: status, cor: "#555" };
  const portalUrl = `${siteUrl}/portal-membro/escalas`;
  const body = `
    <h1>Presen&ccedil;a registrada &#128221;</h1>
    <p>Ol&aacute;, <strong>${sn}</strong>! Seu registro de presen&ccedil;a na escala abaixo foi confirmado pela coordena&ccedil;&atilde;o da <span class="hi">${sp}</span>.</p>
    <div style="background:#f7f6f2;border-radius:10px;padding:20px 24px;margin:20px 0;">
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;width:90px;">Escala</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;font-weight:700;color:#111;font-size:15px;">${st}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;">Data</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#333;font-size:14px;">${dataFmt}${horaFmt}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;border-bottom:1px solid #eee;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td>
          <td style="padding:7px 0;border-bottom:1px solid #eee;font-weight:600;color:#111;">${sm}</td>
        </tr>
        <tr>
          <td style="padding:7px 0;color:#888;font-size:13px;">Presen&ccedil;a</td>
          <td style="padding:7px 0;font-weight:700;font-size:15px;color:${s.cor};">${s.icon}&nbsp; ${s.label}</td>
        </tr>
      </table>
      ${sj ? `<p style="margin:12px 0 0;font-size:13px;color:#555;font-style:italic;">Justificativa: ${sj}</p>` : ""}
    </div>
    <p>Voc&ecirc; pode acompanhar seu hist&oacute;rico de presen&ccedil;as no portal:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Ver minhas escalas &rarr;</a></div>
    <p class="note">Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o da <span style="font-weight:600">${sp}</span>.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tVagaDisponivel(nome: string, paroquia: string, ministerioNome: string, escalaTitulo: string, escalaData: string, escalaHora: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const sf = htmlSafe(ministerioNome); const st = htmlSafe(escalaTitulo);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const horaFmt = escalaHora ? ` &agrave;s ${htmlSafe(escalaHora)}` : "";
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Vaga dispon&iacute;vel &#128276;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Uma vaga em <span class="hi">${sf}</span> ficou dispon&iacute;vel na escala da <span class="hi">${sp}</span>.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFmt}${horaFmt}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td><td style="padding:6px 0;font-weight:600;color:#111;">${sf}</td></tr>
    </table>
    <p>Se voc&ecirc; puder servir nesta data, entre em contato com a coordena&ccedil;&atilde;o o quanto antes.</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tSubstituicaoCriada(paroquia: string, membroNome: string, escalaTitulo: string, escalaData: string, ministerioNome: string, siteUrl: string): string {
  const sp = htmlSafe(paroquia); const sm = htmlSafe(membroNome); const st = htmlSafe(escalaTitulo); const sf = htmlSafe(ministerioNome);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const subsUrl = `${siteUrl}/substituicoes`;
  const body = `
    <h1>Nova solicita&ccedil;&atilde;o de substitui&ccedil;&atilde;o &#128260;</h1>
    <p><span class="hi">${sm}</span> solicitou substitui&ccedil;&atilde;o na escala da <span class="hi">${sp}</span>.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFmt}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td><td style="padding:6px 0;font-weight:600;color:#111;">${sf}</td></tr>
    </table>
    <p>Acesse o painel para aprovar ou rejeitar a solicita&ccedil;&atilde;o:</p>
    <div class="bw"><a href="${subsUrl}" class="btn">Gerenciar substitui&ccedil;&otilde;es &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tSubstituicaoAceita(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Substitui&ccedil;&atilde;o aprovada &#9989;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Sua solicita&ccedil;&atilde;o de substitui&ccedil;&atilde;o na escala <span class="hi">${st}</span> (${dataFmt}) da <span class="hi">${sp}</span> foi <strong>aprovada</strong>.</p>
    <p>Voc&ecirc; est&aacute; liberado(a) desta escala. Obrigado por avisar com anteced&ecirc;ncia!</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tSubstituicaoRecusada(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Substitui&ccedil;&atilde;o n&atilde;o aprovada &#10060;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Sua solicita&ccedil;&atilde;o de substitui&ccedil;&atilde;o na escala <span class="hi">${st}</span> (${dataFmt}) da <span class="hi">${sp}</span> <strong>n&atilde;o foi aprovada</strong> pela coordena&ccedil;&atilde;o.</p>
    <p>Voc&ecirc; <strong>permanece escalado(a)</strong> para esta celebra&ccedil;&atilde;o. Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o.</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Ver minha agenda &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tLembreteEscala(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, escalaHora: string, ministerioNome: string, diasRestantes: number, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo); const sm = htmlSafe(ministerioNome);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const horaFmt = escalaHora ? ` &agrave;s ${htmlSafe(escalaHora)}` : "";
  const prazo = diasRestantes === 0 ? "<strong>hoje</strong>" : diasRestantes === 1 ? "<strong>amanh&atilde;</strong>" : `em <strong>${diasRestantes} dias</strong>`;
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Lembrete de escala &#128276;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Voc&ecirc; tem uma escala ${prazo} na <span class="hi">${sp}</span>.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFmt}${horaFmt}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td><td style="padding:6px 0;font-weight:600;color:#111;">${sm}</td></tr>
    </table>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>
    <p class="note">Se n&atilde;o puder comparecer, solicite substitui&ccedil;&atilde;o com anteced&ecirc;ncia.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tLembreteConfirmacao(nome: string, paroquia: string, escalaTitulo: string, escalaData: string, ministerioNome: string, siteUrl: string): string {
  const sn = htmlSafe(nome); const sp = htmlSafe(paroquia); const st = htmlSafe(escalaTitulo); const sm = htmlSafe(ministerioNome);
  let dataFmt = escalaData;
  try { const [y,mo,d] = escalaData.split("-").map(Number); const M=["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"]; dataFmt=`${d} de ${M[mo-1]} de ${y}`; } catch{/**/}
  const portalUrl = `${siteUrl}/portal-membro/escalas`;
  const body = `
    <h1>&#9888; Confirma&ccedil;&atilde;o pendente</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>A coordena&ccedil;&atilde;o da <span class="hi">${sp}</span> percebeu que voc&ecirc; ainda n&atilde;o confirmou sua presen&ccedil;a na escala abaixo. Por favor, acesse o portal e confirme o mais breve poss&iacute;vel.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:100px;">Escala</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFmt}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Fun&ccedil;&atilde;o</td><td style="padding:6px 0;font-weight:600;color:#111;">${sm}</td></tr>
    </table>
    <div class="bw"><a href="${portalUrl}" class="btn">Confirmar presença &rarr;</a></div>
    <p class="note">Caso n&atilde;o possa comparecer, solicite substitui&ccedil;&atilde;o com anteced&ecirc;ncia pelo portal.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tEventoConvite(nome: string, paroquia: string, titulo: string, data: string, hora: string, siteUrl: string): string {
  const sn = htmlSafe(nome) || "Servidor(a)";
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(titulo);
  let dataFormatada = htmlSafe(data);
  try {
    const [y, mo, d] = data.split("-").map(Number);
    const MESES = ["janeiro","fevereiro","mar&ccedil;o","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
    dataFormatada = `${d} de ${MESES[mo - 1]} de ${y}`;
  } catch { /* mantém formato original */ }
  const horaFmt = hora ? ` &agrave;s ${htmlSafe(hora)}` : "";
  const portalUrl = `${siteUrl}/portal-membro/home`;
  const body = `
    <h1>Novo evento! &#128197;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      Voc&ecirc; foi convidado(a) para o seguinte evento da
      <span class="hi">${sp}</span>:
    </p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:80px;">Evento</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Data</td><td style="padding:6px 0;font-weight:600;color:#111;">${dataFormatada}${horaFmt}</td></tr>
    </table>
    <p>Acesse o portal para ver mais detalhes e confirmar sua presen&ccedil;a:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Acessar o portal &rarr;</a></div>
    <p class="note">Em caso de d&uacute;vidas, entre em contato com a coordena&ccedil;&atilde;o da ${sp}.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

// ─── Consulta de disponibilidade (Consultas extraordinárias) ──────────────────
// Reaproveita os campos genéricos do body: escalaTitulo = título da consulta,
// escalaData = prazo de resposta já formatado ("DD/MM/AAAA às HH:MM").
function tConsultaDisponibilidade(nome: string, paroquia: string, titulo: string, prazo: string, siteUrl: string): string {
  const sn = htmlSafe(nome) || "Servidor(a)";
  const sp = htmlSafe(paroquia);
  const st = htmlSafe(titulo);
  const sz = htmlSafe(prazo);
  const portalUrl = `${siteUrl}/portal-membro/disponibilidade`;
  const body = `
    <h1>Consulta de disponibilidade &#128197;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>
      A coordena&ccedil;&atilde;o da <span class="hi">${sp}</span> quer saber se voc&ecirc;
      consegue servir em uma celebra&ccedil;&atilde;o:
    </p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 0;color:#888;font-size:13px;width:110px;">Consulta</td><td style="padding:6px 0;font-weight:600;color:#111;">${st}</td></tr>
      <tr><td style="padding:6px 0;color:#888;font-size:13px;">Responder at&eacute;</td><td style="padding:6px 0;font-weight:600;color:#111;">${sz}</td></tr>
    </table>
    <p>Informe, por data (ou dia da semana) e por fun&ccedil;&atilde;o, se voc&ecirc; pode ou n&atilde;o:</p>
    <div class="bw"><a href="${portalUrl}" class="btn">Responder no portal &rarr;</a></div>
    <p class="note">Sua resposta vale s&oacute; para esta consulta e n&atilde;o altera suas indisponibilidades.</p>`;
  return baseLayout(paroquia, body, siteUrl);
}

function tAvisoReserva(nome: string, paroquia: string, mensagem: string, siteUrl: string): string {
  const sn = htmlSafe(nome) || "Servidor(a)";
  const sm = htmlSafe(mensagem).replace(/\r?\n/g, "<br>");
  const body = `
    <h1>Aviso importante &#128276;</h1>
    <p>Ol&aacute;, <span class="hi">${sn}</span>!</p>
    <p>Tentamos avisar voc&ecirc; pelo WhatsApp, mas a mensagem n&atilde;o foi entregue. Segue o aviso:</p>
    <div style="margin:16px 0;padding:14px 16px;background:#f8f6f1;border-radius:8px;color:#111;">${sm}</div>
    <div class="bw"><a href="${siteUrl}/portal-membro" class="btn">Abrir o portal &rarr;</a></div>`;
  return baseLayout(paroquia, body, siteUrl);
}

// ─── Gerador de ICS (para anexo no e-mail) ────────────────────────────────────

function gerarIcsContent(titulo: string, data: string, horaInicio: string, horaFim: string, ministerio: string, local: string): string {
  function toIcsDate(dateStr: string, horaStr: string): string {
    if (!horaStr) return dateStr.replace(/-/g, "");
    const [y, mo, d] = dateStr.split("-");
    const [h, m] = horaStr.split(":");
    let hUtc = parseInt(h, 10) + 3; // UTC-3 → UTC
    let dNum = parseInt(d, 10);
    if (hUtc >= 24) { hUtc -= 24; dNum += 1; }
    return `${y}${mo}${String(dNum).padStart(2, "0")}T${String(hUtc).padStart(2, "0")}${m}00Z`;
  }
  const dtStart = toIcsDate(data, horaInicio);
  const dtEnd   = toIcsDate(data, horaFim || horaInicio);
  const isAllDay = !horaInicio;
  const uid = `lumen-${data}-${Date.now()}@lumenpastoral`;
  const safe = (s: string) => s.replace(/[,;\\]/g, "").replace(/\n/g, "\\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Lumen Pastoral//Portal do Servidor//PT",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `SUMMARY:${safe(titulo)}`,
    isAllDay ? `DTSTART;VALUE=DATE:${dtStart}` : `DTSTART:${dtStart}`,
    isAllDay ? `DTEND;VALUE=DATE:${dtEnd}`     : `DTEND:${dtEnd}`,
    ministerio ? `DESCRIPTION:Função\\: ${safe(ministerio)}` : "",
    local      ? `LOCATION:${safe(local)}` : "",
    "STATUS:CONFIRMED",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Lembrete de escala",
    "TRIGGER:-PT1H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean).join("\r\n");
  return lines;
}

// ─── Resend API ────────────────────────────────────────────────────────────────

interface SendOpts {
  apiKey: string; from: string; to: string; subject: string; html: string;
  icsAttachment?: { filename: string; content: string }; // content = base64
}

async function sendViaResend(o: SendOpts): Promise<{ ok: boolean; id?: string; error?: string }> {
  // TextEncoder garante UTF-8 explícito: evita encoding incorreto no Deno fetch
  const body: Record<string, unknown> = {
    from: o.from, to: [o.to], subject: o.subject, html: o.html,
  };
  if (o.icsAttachment) {
    body.attachments = [{ filename: o.icsAttachment.filename, content: o.icsAttachment.content }];
  }
  const payload = new TextEncoder().encode(JSON.stringify(body));
  // O Resend limita a 10 requisições/s: em disparo em massa responde 429. Repete com espera
  // (respeita Retry-After) em vez de perder o e-mail.
  const res = await comRetry(() => fetch("https://api.resend.com/emails", {
    method:  "POST",
    headers: {
      "Authorization": `Bearer ${o.apiKey}`,
      "Content-Type":  "application/json; charset=utf-8",
      "Accept":        "application/json",
    },
    body: payload,
  }));
  if (!res.ok) {
    const err = await res.text();
    return { ok: false, error: `Resend ${res.status}: ${err}` };
  }
  const data = await res.json() as { id?: string };
  return { ok: true, id: data.id };
}

// ─── Log de envio (não bloqueia delivery em caso de falha) ──────────────────────

// deno-lint-ignore no-explicit-any
async function logEmail(admin: any, entry: {
  tipo: string; destinatario: string; assunto: string;
  status: "enviado" | "erro"; provider: string;
  provider_id?: string; erro?: string; paroquia?: string; requesterId?: string | null;
}) {
  try {
    await admin.from("email_logs").insert({
      tipo:               entry.tipo,
      destinatario:       entry.destinatario,
      assunto:            entry.assunto,
      status:             entry.status,
      provider:           entry.provider,
      provider_id:        entry.provider_id       ?? null,
      erro:               entry.erro              ?? null,
      paroquia:           entry.paroquia          ?? null,
      requester_user_id:  entry.requesterId       ?? null,
    });
  } catch { /* falha no log nunca deve bloquear o envio */ }
}

// ─── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  const json = (d: unknown, s = 200) =>
    new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

  try {
    const resendKey = Deno.env.get("RESEND_API_KEY");
    const siteUrl   = (Deno.env.get("SITE_URL") ?? "").replace(/\/$/, "");
    const emailFrom = Deno.env.get("EMAIL_FROM") ?? "Lumen Pastoral <noreply@lumenpastoral.com.br>";

    if (!resendKey) return json({ ok: false, error: "RESEND_API_KEY not configured" },   503);
    if (!siteUrl)   return json({ ok: false, error: "SITE_URL not configured" },          503);

    // Autenticação interna via x-email-secret (timing-safe, mesmo padrão de send-push)
    const emailSecret = Deno.env.get("INTERNAL_EMAIL_SECRET") ?? "";
    if (!emailSecret) return json({ ok: false, error: "Service unavailable" }, 503);
    const callerSecret = req.headers.get("x-email-secret") ?? "";
    const enc = new TextEncoder();
    const secretBytes = enc.encode(emailSecret);
    const callerBytes  = enc.encode(callerSecret);
    let diff = secretBytes.length !== callerBytes.length ? 1 : 0;
    const cmpLen = Math.min(secretBytes.length, callerBytes.length);
    for (let i = 0; i < cmpLen; i++) diff |= secretBytes[i] ^ callerBytes[i];
    const secretAuthorized = diff === 0;

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Identifica o usuário autenticado (para rate limiting por conta)
    const authToken = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    let requesterId: string | null = null;
    try {
      const { data: { user } } = await admin.auth.getUser(authToken);
      requesterId = user?.id ?? null;
    } catch { /* não-fatal — rate limit por destinatário ainda se aplica */ }

    const body = await req.json() as { template: string; to?: string; nome?: string; paroquia?: string; code?: string; escalaTitulo?: string; escalaData?: string; escalaHora?: string; ministerioNome?: string; pendentes?: number; total?: number; redirectTo?: string; token?: string; from?: string; escalasItems?: Array<{ titulo: string; data: string; hora: string; ministerioNome: string }>; acao?: string; status?: string; justificativa?: string; mensagem?: string };
    const { template, nome = "", paroquia = "Pastoral", code = "", escalaTitulo = "", escalaData = "", escalaHora = "", ministerioNome = "", pendentes = 0, total = 0, redirectTo = "", token = "", from: bodyFrom = "", escalasItems = [] as Array<{ titulo: string; data: string; hora: string; ministerioNome: string }>, acao = "", status: statusPresenca = "", justificativa = "", mensagem = "" } = body;
    let to = body.to ?? "";

    if (!template) return json({ ok: false, error: "Missing field: template" }, 400);

    // x-email-secret: triggers do banco (server-to-server).
    // JWT válido: frontend — aceito apenas para mfa_admin_code (usuário autenticado).
    // reset_senha: chamado por usuário não autenticado (esqueceu a senha) — sem JWT nem
    // secret; protegido pelo rate limiter (check_email_rate_limit) aplicado logo abaixo.
    const isPublicTemplate = template === "reset_senha";
    if (!secretAuthorized && !isPublicTemplate && !(template === "mfa_admin_code" && requesterId !== null)) {
      return json({ ok: false, error: "Unauthorized" }, 401);
    }

    // ── Template: ativacao_por_token ─────────────────────────────────────────
    // Não requer 'to': busca o email a partir do token_acesso no banco.
    // Usado pela rota /membro/primeiro-acesso quando o membro NÃO está
    // autenticado e clica em "Reenviar meu link de acesso".
    if (template === "ativacao_por_token") {
      if (!token) return json({ ok: false, error: "Missing field: token" }, 400);

      // Lookup: email + nome + paróquia por token_acesso
      const { data: mem } = await (admin as any)
        .from("membros")
        .select("email, nome, paroquias!inner(nome)")
        .eq("token_acesso", token)
        .eq("ativo", true)
        .maybeSingle();

      if (!mem?.email) return json({ ok: false, error: "token_not_found" }, 404);

      const memEmail   = mem.email as string;
      const memNome    = (mem.nome ?? "") as string;
      const memParoq   = ((mem.paroquias as any)?.nome ?? "Pastoral") as string;
      const activLink  = `${siteUrl}/membro/primeiro-acesso`;

      const { data: ld2, error: le2 } = await admin.auth.admin.generateLink({
        type: "magiclink", email: memEmail,
        options: { redirectTo: activLink },
      });
      if (le2 || !ld2?.properties?.action_link)
        return json({ ok: false, error: le2?.message ?? "Failed to generate link" }, 500);

      const sub2  = `${htmlSafe(memParoq)} — Acesse sua conta`;
      const html2 = tReenvioAtivacao(memNome, memParoq, ld2.properties.action_link, siteUrl);
      const r2    = await sendViaResend({ apiKey: resendKey, from: emailFrom, to: memEmail, subject: sub2, html: html2 });
      await logEmail(admin, { tipo: "ativacao_por_token", destinatario: memEmail, assunto: sub2,
        status: r2.ok ? "enviado" : "erro", provider: "resend", provider_id: r2.id,
        erro: r2.error, paroquia: memParoq, requesterId });
      return json({ ok: r2.ok }, r2.ok ? 200 : 502);
    }

    if (!to) return json({ ok: false, error: "Missing field: to" }, 400);

    // ── Rate limiting ──────────────────────────────────────────────────────────
    const { data: rateCheck } = await admin.rpc("check_email_rate_limit", {
      p_destinatario: to,
      p_tipo:         template,
      p_requester_id: requesterId,
    });
    if (rateCheck && !rateCheck.allowed) {
      await logEmail(admin, {
        tipo: template, destinatario: to, assunto: `[BLOQUEADO] ${template}`,
        status: "erro", provider: "rate_limit", erro: rateCheck.reason, paroquia,
      });
      return json({ ok: false, error: rateCheck.reason ?? "Rate limit excedido" }, 429);
    }

    let subject = "", html = "";
    let fallbackMfaCode: string | null = null; // código plaintext só retornado quando e-mail falha

    // ── Templates de ativação de conta (recovery link) ──────────────────────
    // Usa type:"recovery" para garantir que updateUser({ password }) funcione
    // mesmo quando o usuário já possui encrypted_password de tentativa anterior.
    if (template === "ativacao_conta" || template === "reenvio_ativacao") {
      // Strip query string: Supabase valida redirectTo comparando apenas origin+path.
      const safeRedirect = (() => {
        try {
          const u = new URL(redirectTo || `${siteUrl}/membro/primeiro-acesso`);
          u.search = ""; u.hash = "";
          return u.toString();
        } catch { return `${siteUrl}/membro/primeiro-acesso`; }
      })();
      const { data: ld, error: le } = await admin.auth.admin.generateLink({
        type:    "recovery",
        email:   to,
        options: { redirectTo: safeRedirect },
      });
      if (le || !ld?.properties?.action_link)
        return json({ ok: false, error: le?.message ?? "Failed to generate activation link" }, 500);

      if (template === "ativacao_conta") {
        // — = em dash; acento no assunto via Unicode escape (encoding-safe)
        subject = `${paroquia} — Sua conta foi aprovada!`;
        html    = tAtivacaoConta(nome, paroquia, ld.properties.action_link, siteUrl);
      } else {
        subject = `${paroquia} — Novo link de ativação`;
        html    = tReenvioAtivacao(nome, paroquia, ld.properties.action_link, siteUrl);
      }

    // ── Reset de senha ───────────────────────────────────────────────────────
    } else if (template === "reset_senha") {
      const fp = bodyFrom || new URL(req.url).searchParams.get("from") || "membro";

      // Busca nome/paróquia do membro quando não fornecidos pelo chamador
      let resolvedNome = nome;
      let resolvedParoquia = paroquia === "Pastoral" ? "" : paroquia;
      if (!resolvedNome || !resolvedParoquia) {
        const { data: mem } = await (admin as any)
          .from("membros")
          .select("nome, paroquias!inner(nome)")
          .ilike("email", to.trim())
          .eq("ativo", true)
          .maybeSingle();
        if (mem) {
          resolvedNome      = resolvedNome      || (mem.nome ?? "");
          resolvedParoquia  = resolvedParoquia  || ((mem.paroquias as any)?.nome ?? "");
        }
      }
      const displayParoquia = resolvedParoquia || "Portal";

      // Usa /membro/primeiro-acesso como redirectTo — está na whitelist do Supabase.
      // O __root.tsx intercepta PASSWORD_RECOVERY e roteia para /reset-senha
      // ou /membro/primeiro-acesso conforme conta_ativada.
      // NÃO usar /reset-senha diretamente: pode não estar na additional_redirect_urls.
      const isAdminContext = fp === "admin";
      const safeRedirectTo = isAdminContext
        ? `${siteUrl}/auth/callback`
        : `${siteUrl}/membro/primeiro-acesso`;

      const { data: ld, error: le } = await admin.auth.admin.generateLink({
        type:    "recovery",
        email:   to,
        options: { redirectTo: safeRedirectTo },
      });
      if (le || !ld?.properties?.action_link)
        return json({ ok: false, error: le?.message ?? "Failed to generate reset link" }, 500);

      subject = `${displayParoquia} — Redefinição de senha`;
      html    = tResetSenha(resolvedNome, displayParoquia, ld.properties.action_link, siteUrl);

    // ── MFA Admin — gera código, armazena hash, envia ────────────────────────
    } else if (template === "mfa_admin_code") {
      // Geração do código e hash acontece aqui (nunca no cliente)
      const mfaCode     = generateMfaCode();
      const mfaCodeHash = await sha256hex(mfaCode);

      // Armazena hash no banco via service role (nunca o código plaintext)
      const { error: storeErr } = await admin.rpc("store_admin_mfa_code", {
        p_user_email: to,
        p_code_hash:  mfaCodeHash,
      });
      if (storeErr) return json({ ok: false, error: storeErr.message }, 500);

      fallbackMfaCode = mfaCode; // guardado para fallback em caso de falha no envio
      subject = `${mfaCode} é o seu código de verificação — ${paroquia || "Lumen Pastoral"}`;
      html    = tMfaAdminCode(nome, paroquia, mfaCode, siteUrl);

    // ── Boas-vindas ──────────────────────────────────────────────────────────
    } else if (template === "boas_vindas") {
      subject = `${paroquia} — Bem-vindo(a) ao portal!`;
      html    = tBoasVindas(nome, paroquia, siteUrl);

    // ── Escala atribuída ─────────────────────────────────────────────────────
    } else if (template === "escala_atribuida") {
      subject = `${paroquia} — Você foi escalado(a): ${escalaTitulo}`;
      html    = tEscalaAtribuida(nome, paroquia, escalaTitulo, escalaData, ministerioNome, siteUrl);

    } else if (template === "lembrete_presenca_coord") {
      subject = `${paroquia} — Presenças pendentes: ${escalaTitulo}`;
      html    = tLembretePresencaCoord(paroquia, escalaTitulo, escalaData, escalaHora, pendentes, total, siteUrl);

    } else if (template === "lembrete_presenca_admin") {
      subject = `[Atenção] ${paroquia} — Presenças não registradas: ${escalaTitulo}`;
      html    = tLembretePresencaAdmin(paroquia, escalaTitulo, escalaData, pendentes, total, siteUrl);

    } else if (template === "evento_convite") {
      subject = `${paroquia} — ${escalaTitulo || "Novo evento"}`;
      html    = tEventoConvite(nome, paroquia, escalaTitulo, escalaData, escalaHora, siteUrl);

    } else if (template === "aviso_reserva") {
      subject = `${paroquia} — Aviso importante`;
      html    = tAvisoReserva(nome, paroquia, mensagem, siteUrl);

    } else if (template === "consulta_disponibilidade") {
      subject = `${paroquia} — Consulta de disponibilidade: ${escalaTitulo}`;
      html    = tConsultaDisponibilidade(nome, paroquia, escalaTitulo, escalaData, siteUrl);

    // ── Escala publicada (notifica membro escalado) ──────────────────────────
    } else if (template === "escala_publicada") {
      subject = `${paroquia} — Escala publicada: ${escalaTitulo}`;
      html    = tEscalaPublicada(nome, paroquia, escalaTitulo, escalaData, escalaHora, ministerioNome, siteUrl);

    // ── Escala alterada (data/hora/local mudou) ──────────────────────────────
    } else if (template === "escala_alterada") {
      subject = `${paroquia} — Escala atualizada: ${escalaTitulo}`;
      html    = tEscalaAlterada(nome, paroquia, escalaTitulo, escalaData, escalaHora, ministerioNome, siteUrl);

    // ── Substituições ────────────────────────────────────────────────────────
    } else if (template === "escala_cancelada") {
      subject = `${paroquia} — Escala cancelada: ${escalaTitulo}`;
      html    = tEscalaCancelada(nome, paroquia, escalaTitulo, escalaData, escalaHora, ministerioNome, siteUrl);

    } else if (template === "registro_presenca_membro") {
      const isFaltou = statusPresenca === "faltou";
      subject = isFaltou
        ? `${paroquia} — Aus&ecirc;ncia registrada: ${escalaTitulo}`
        : `${paroquia} — Presen&ccedil;a registrada: ${escalaTitulo}`;
      html = tRegistroPresencaMembro(nome, paroquia, escalaTitulo, escalaData, escalaHora, ministerioNome, statusPresenca, justificativa, siteUrl);

    } else if (template === "escala_resumo_periodo") {
      const isCancel = acao === "cancelada";
      const n = escalasItems.length;
      subject = isCancel
        ? `${paroquia} — ${n > 1 ? `${n} escalas canceladas` : `Escala cancelada: ${escalasItems[0]?.titulo ?? ""}`}`
        : `${paroquia} — ${n > 1 ? `${n} escalas publicadas` : `Escala publicada: ${escalasItems[0]?.titulo ?? ""}`}`;
      html = tEscalaResumoPeriodo(nome, paroquia, acao, escalasItems, siteUrl);

    } else if (template === "vaga_disponivel") {
      subject = `${paroquia} — Vaga disponível: ${ministerioNome}`;
      html    = tVagaDisponivel(nome, paroquia, ministerioNome, escalaTitulo, escalaData, escalaHora, siteUrl);

    } else if (template === "substituicao_criada") {
      subject = `${paroquia} — Substituição solicitada: ${escalaTitulo}`;
      html    = tSubstituicaoCriada(paroquia, nome, escalaTitulo, escalaData, ministerioNome, siteUrl);

    } else if (template === "substituicao_aceita") {
      subject = `${paroquia} — Substituição aprovada: ${escalaTitulo}`;
      html    = tSubstituicaoAceita(nome, paroquia, escalaTitulo, escalaData, siteUrl);

    } else if (template === "substituicao_recusada") {
      subject = `${paroquia} — Substituição não aprovada: ${escalaTitulo}`;
      html    = tSubstituicaoRecusada(nome, paroquia, escalaTitulo, escalaData, siteUrl);

    // ── Lembrete de escala (1–2 dias antes) ─────────────────────────────────
    } else if (template === "lembrete_escala") {
      const diasRestantes = Number(body.total ?? 1);
      subject = `${paroquia} — Lembrete: ${escalaTitulo}`;
      html    = tLembreteEscala(nome, paroquia, escalaTitulo, escalaData, escalaHora, ministerioNome, diasRestantes, siteUrl);

    // ── Lembrete de confirmação (enviado pelo coordenador manualmente) ────────
    } else if (template === "lembrete_confirmacao") {
      subject = `${paroquia} — ⚠️ Confirmação pendente: ${escalaTitulo}`;
      html    = tLembreteConfirmacao(nome, paroquia, escalaTitulo, escalaData, ministerioNome, siteUrl);

    } else {
      return json({ ok: false, error: `Unknown template: ${template}` }, 400);
    }

    // Anexa .ics nos e-mails de escala (publicada + lembretes) para import direto no calendário
    let icsAttachment: { filename: string; content: string } | undefined;
    if (escalaTitulo && escalaData && ["escala_publicada", "lembrete_escala", "lembrete_confirmacao"].includes(template)) {
      try {
        const icsText = gerarIcsContent(escalaTitulo, escalaData, escalaHora, "", ministerioNome, "");
        icsAttachment = {
          filename: `escala-${escalaData}.ics`,
          content:  btoa(unescape(encodeURIComponent(icsText))),
        };
      } catch { /* não bloqueia o envio se ICS falhar */ }
    }

    const result = await sendViaResend({ apiKey: resendKey, from: emailFrom, to, subject, html, icsAttachment });

    await logEmail(admin, {
      tipo:         template,
      destinatario: to,
      assunto:      subject,
      status:       result.ok ? "enviado" : "erro",
      provider:     "resend",
      provider_id:  result.id,
      erro:         result.error,
      paroquia,
      requesterId,
    });

    // Fallback MFA: se o e-mail falhou (ex: cota Resend esgotada) mas o código
    // já foi armazenado no banco, retorna o código na resposta para exibição
    // na tela. Seguro porque o usuário já passou pela autenticação de senha.
    if (!result.ok && fallbackMfaCode) {
      return json({ ok: true, fallback_code: fallbackMfaCode, email_failed: true }, 200);
    }

    return json(result, result.ok ? 200 : 502);

  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
