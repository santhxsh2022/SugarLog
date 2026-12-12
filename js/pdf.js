/**
 * Minimal zero-dependency PDF 1.4 generator for offline daily reports.
 * Supports ASCII text with automatic line wrapping.
 */

function escapePdfText(str) {
  return String(str)
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapLine(line, maxChars = 76) {
  if (line.length <= maxChars) return [line];
  const words = line.split(" ");
  const out = [];
  let current = "";
  for (const w of words) {
    if ((current + (current ? " " : "") + w).length > maxChars) {
      if (current) out.push(current);
      current = w;
    } else {
      current = current ? `${current} ${w}` : w;
    }
  }
  if (current) out.push(current);
  return out;
}

export function generateReportPdfBlob(title, bodyText) {
  const rawLines = bodyText.split(/\r?\n/);
  const lines = [];
  for (const l of rawLines) {
    lines.push(...wrapLine(l, 74));
  }

  const streamCommands = [
    "BT",
    "/F1 18 Tf",
    "50 760 Td",
    `(${escapePdfText(title)}) Tj`,
    "/F1 12 Tf",
    "0 -28 Td"
  ];

  for (const line of lines) {
    streamCommands.push(`(${escapePdfText(line)}) Tj`);
    streamCommands.push("0 -18 Td");
  }
  streamCommands.push("ET");
  const contentStream = streamCommands.join("\n");

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  return new Blob([pdf], { type: "application/pdf" });
}
