// Relatório de presença de uma formação (PDF A4), gerado no navegador.
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";

export type RelatorioPessoa = {
  nome: string;
  presente: boolean | null;
  justificativa: string | null;
};

export type RelatorioMaterial = {
  titulo: string;
  tipo: string;
  url: string | null;
  arquivo_nome: string | null;
};

export type RelatorioFormacao = {
  paroquiaNome: string;
  titulo: string;
  data_inicio: string;
  local: string | null;
  responsaveis: string | null;
  descricao: string | null;
  conteudoAplicado: string | null;
  confirmadaEm: string | null;
  confirmadaPorNome: string | null;
  pessoas: RelatorioPessoa[];
  materiais: RelatorioMaterial[];
};

export function dataHoraFormacao(dataInicio: string) {
  const dia = format(
    parseISO(dataInicio.slice(0, 10)),
    "EEEE, d 'de' MMMM 'de' yyyy",
    { locale: ptBR },
  );
  const hora = dataInicio.slice(11, 16);
  const cap = dia.charAt(0).toUpperCase() + dia.slice(1);
  return hora && hora !== "00:00" ? `${cap}, ${hora}` : cap;
}

export function separarPessoas(pessoas: RelatorioPessoa[]) {
  const byNome = (a: RelatorioPessoa, b: RelatorioPessoa) =>
    a.nome.localeCompare(b.nome, "pt-BR");
  return {
    presentes: pessoas.filter((p) => p.presente === true).sort(byNome),
    ausentes: pessoas.filter((p) => p.presente === false).sort(byNome),
    semRegistro: pessoas.filter((p) => p.presente === null).sort(byNome),
  };
}

export function nomeArquivoRelatorio(r: RelatorioFormacao) {
  const slug = r.titulo
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 40);
  return `presenca-${slug || "formacao"}-${r.data_inicio.slice(0, 10)}.pdf`;
}

/** Texto curto para colar no WhatsApp. */
export function textoResumoRelatorio(r: RelatorioFormacao) {
  const { presentes, ausentes } = separarPessoas(r.pessoas);
  const linhas = [
    `*${r.titulo}*`,
    `${dataHoraFormacao(r.data_inicio)}${r.local ? ` · ${r.local}` : ""}`,
    "",
    `*Presentes (${presentes.length}):*`,
    ...presentes.map((p) => `• ${p.nome}`),
  ];
  if (ausentes.length > 0) {
    linhas.push(
      "",
      `*Ausentes (${ausentes.length}):*`,
      ...ausentes.map(
        (p) => `• ${p.nome}${p.justificativa ? ` (${p.justificativa})` : ""}`,
      ),
    );
  }
  if (r.conteudoAplicado) {
    linhas.push("", "*O que foi aplicado:*", r.conteudoAplicado);
  }
  if (r.confirmadaEm) {
    linhas.push(
      "",
      `Lista confirmada${r.confirmadaPorNome ? ` por ${r.confirmadaPorNome}` : ""} em ${format(parseISO(r.confirmadaEm), "dd/MM/yyyy HH:mm")}.`,
    );
  }
  return linhas.join("\n");
}

export async function gerarRelatorioFormacaoPDF(
  r: RelatorioFormacao,
): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");

  const doc = new jsPDF("p", "mm", "a4");
  const W = 210;
  const M = 16;
  const NAVY: [number, number, number] = [15, 23, 42];
  const GOLD: [number, number, number] = [245, 158, 11];
  const GRAY: [number, number, number] = [100, 116, 139];
  const BORDER: [number, number, number] = [226, 232, 240];

  // Cabeçalho
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, W, 30, "F");
  doc.setFillColor(...GOLD);
  doc.rect(0, 30, W, 1.2, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("Relatório de presença", M, 13);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.text(r.paroquiaNome || "Pastoral", M, 21);

  let y = 42;
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  const tituloLinhas = doc.splitTextToSize(r.titulo, W - 2 * M);
  doc.text(tituloLinhas, M, y);
  y += tituloLinhas.length * 6 + 1;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...GRAY);
  const info = [
    dataHoraFormacao(r.data_inicio),
    r.local,
    r.responsaveis ? `Responsáveis: ${r.responsaveis}` : null,
  ].filter(Boolean) as string[];
  for (const l of info) {
    doc.text(l, M, y);
    y += 5;
  }

  const { presentes, ausentes, semRegistro } = separarPessoas(r.pessoas);
  const total = r.pessoas.length;
  y += 2;
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.text(
    `Presentes: ${presentes.length}   ·   Ausentes: ${ausentes.length}` +
      (semRegistro.length ? `   ·   Sem registro: ${semRegistro.length}` : "") +
      (total
        ? `   ·   Frequência: ${Math.round((presentes.length / total) * 100)}%`
        : ""),
    M,
    y,
  );
  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...GRAY);
  doc.text(
    r.confirmadaEm
      ? `Lista confirmada${r.confirmadaPorNome ? ` por ${r.confirmadaPorNome}` : ""} em ${format(parseISO(r.confirmadaEm), "dd/MM/yyyy 'às' HH:mm")}.`
      : "Lista de presença ainda NÃO confirmada pela coordenação.",
    M,
    y,
  );
  y += 7;

  const secao = (t: string) => {
    if (y > 265) {
      doc.addPage();
      y = 20;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...NAVY);
    doc.text(t, M, y);
    doc.setDrawColor(...GOLD);
    doc.setLineWidth(0.5);
    doc.line(M, y + 1.5, M + 20, y + 1.5);
    y += 6;
  };

  const texto = (t: string) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...NAVY);
    for (const linha of doc.splitTextToSize(t, W - 2 * M)) {
      if (y > 280) {
        doc.addPage();
        y = 20;
      }
      doc.text(linha, M, y);
      y += 4.6;
    }
    y += 3;
  };

  if (r.descricao) {
    secao("Tema / pauta");
    texto(r.descricao);
  }
  if (r.conteudoAplicado) {
    secao("O que foi aplicado");
    texto(r.conteudoAplicado);
  }

  if (r.materiais.length > 0) {
    secao("Materiais de apoio");
    texto(
      r.materiais
        .map(
          (m) =>
            `• ${m.titulo}${m.arquivo_nome ? ` (arquivo: ${m.arquivo_nome})` : m.url ? ` — ${m.url}` : ""}`,
        )
        .join("\n"),
    );
  }

  secao("Lista de presença");
  const body = [
    ...presentes.map((p) => [p.nome, "Presente", ""]),
    ...ausentes.map((p) => [p.nome, "Ausente", p.justificativa ?? ""]),
    ...semRegistro.map((p) => [p.nome, "Sem registro", ""]),
  ].map((row, i) => [String(i + 1), ...row]);

  autoTable(doc, {
    startY: y,
    head: [["#", "Membro", "Situação", "Justificativa"]],
    body,
    margin: { left: M, right: M },
    styles: {
      fontSize: 9,
      cellPadding: 2.2,
      textColor: NAVY,
      lineColor: BORDER,
      lineWidth: 0.1,
    },
    headStyles: {
      fillColor: NAVY,
      textColor: [255, 255, 255],
      fontStyle: "bold",
    },
    columnStyles: {
      0: { cellWidth: 9, halign: "right" },
      1: { cellWidth: 70 },
      2: { cellWidth: 26 },
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    didParseCell: (data: any) => {
      if (data.section === "body" && data.column.index === 2) {
        const v = data.cell.raw;
        data.cell.styles.textColor =
          v === "Presente"
            ? [5, 150, 105]
            : v === "Ausente"
              ? [220, 38, 38]
              : GRAY;
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  // Rodapé
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(7.5);
    doc.setTextColor(...GRAY);
    doc.text(
      `Gerado em ${format(new Date(), "dd/MM/yyyy HH:mm")} · Lumen Pastoral`,
      M,
      290,
    );
    doc.text(`${i}/${pages}`, W - M, 290, { align: "right" });
  }

  return doc.output("blob");
}
