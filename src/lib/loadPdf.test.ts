import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { loadPdf } from "./loadPdf";

/**
 * PDF avec une mise à jour incrémentale qui redéfinit l'objet 4 (contenu de
 * la page) en génération 1, comme le fait un lecteur qui enregistre un
 * formulaire rempli par ajout.
 */
function incrementalPdf(): Uint8Array {
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  const obj = (n: number, gen: number, body: string) => {
    offsets[n] = out.length;
    out += `${n} ${gen} obj\n${body}\nendobj\n`;
  };
  const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  obj(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(3, 0, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>");
  obj(4, 0, stream("BT /F1 20 Tf 30 200 Td (Ancien) Tj ET"));
  obj(5, 0, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let n = 6; n <= 12; n++) obj(n, 0, `<< /Filler ${n} >>`);
  const pad = (n: number) => String(n).padStart(10, "0");
  let xref = out.length;
  out += `xref\n0 13\n0000000000 65535 f \n`;
  for (let n = 1; n <= 12; n++) out += `${pad(offsets[n])} 00000 n \n`;
  out += `trailer\n<< /Size 13 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const prev = xref;
  // Mise à jour : l'objet 4 devient « 4 1 obj », la page le référence en génération 1.
  obj(4, 1, stream("BT /F1 20 Tf 30 200 Td (Nouveau) Tj ET"));
  obj(3, 0, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 1 R /Resources << /Font << /F1 5 0 R >> >> >>");
  xref = out.length;
  out += `xref\n0 1\n0000000000 65535 f \n3 2\n${pad(offsets[3])} 00000 n \n${pad(offsets[4])} 00001 n \n`;
  out += `trailer\n<< /Size 13 /Root 1 0 R /Prev ${prev} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

async function readText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 } as never).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  return (content.items as { str: string }[]).map((i) => i.str).join(" ");
}

describe("ouverture des PDF enregistrés par ajouts", () => {
  it("pdf-lib seul garde les deux générations d'un même objet", async () => {
    const doc = await PDFDocument.load(incrementalPdf(), { updateMetadata: false });
    const four = doc.context.enumerateIndirectObjects().filter(([r]) => r.objectNumber === 4);
    expect(four.map(([r]) => r.generationNumber).sort()).toEqual([0, 1]);
    // … et le fichier qu'il enregistre a une table des objets décalée.
    await expect(readText(await doc.save())).rejects.toThrow(/XRef/);
  });

  it("ne garde que la génération récente : le fichier réenregistré reste lisible", async () => {
    expect(await readText(incrementalPdf())).toBe("Nouveau");
    const doc = await loadPdf(incrementalPdf());
    const four = doc.context.enumerateIndirectObjects().filter(([r]) => r.objectNumber === 4);
    expect(four.map(([r]) => r.generationNumber)).toEqual([1]);
    expect(await readText(await doc.save())).toBe("Nouveau");
  });
});
