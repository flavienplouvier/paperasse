import { PDFDocument } from "pdf-lib";

/**
 * Ouvre un PDF avec pdf-lib pour le modifier.
 *
 * Un PDF enregistré par ajouts successifs peut redéfinir un objet avec un
 * numéro de génération plus élevé (« 792 1 obj » remplace « 792 0 obj »).
 * pdf-lib garde alors les deux versions et, à l'enregistrement, écrit deux
 * entrées pour le même numéro : la table des objets se décale et le fichier
 * produit devient illisible (« Bad XRef entry »). Seule la génération la plus
 * récente est valable : les autres sont retirées.
 */
export async function loadPdf(bytes: Uint8Array | ArrayBuffer): Promise<PDFDocument> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  dropStaleGenerations(doc);
  return doc;
}

export function dropStaleGenerations(doc: PDFDocument): number {
  const latest = new Map<number, number>();
  const refs = doc.context.enumerateIndirectObjects().map(([ref]) => ref);
  for (const ref of refs) {
    const g = latest.get(ref.objectNumber);
    if (g === undefined || ref.generationNumber > g) latest.set(ref.objectNumber, ref.generationNumber);
  }
  let dropped = 0;
  for (const ref of refs) {
    if (ref.generationNumber < latest.get(ref.objectNumber)!) {
      doc.context.delete(ref);
      dropped++;
    }
  }
  return dropped;
}
