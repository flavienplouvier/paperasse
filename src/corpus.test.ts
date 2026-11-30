import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { exportPdf } from "./lib/exportPdf";
import { compressPdf } from "./lib/compress";
import { insertFiles } from "./lib/pageOps";
import type { Annotation, TextLine } from "./lib/types";

/**
 * Corpus de vrais PDF : chaque fichier d'un dossier passe par le moteur
 * (modifier du texte, compression sans perte, ajout de pages) et le résultat
 * est relu pour détecter une corruption silencieuse (texte perdu, champs
 * disparus, pages en moins).
 *
 * Ignoré sauf si CORPUS désigne un dossier ; les fichiers sont lus sur place
 * et le rapport (CORPUS_REPORT, par défaut corpus-report.md) reste local :
 *   CORPUS=~/mes-pdf npx vitest run src/corpus.test.ts
 */

const DIR = process.env.CORPUS;
const REPORT = process.env.CORPUS_REPORT ?? "corpus-report.md";

function listPdfs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listPdfs(p));
    else if (/\.pdf$/i.test(name)) out.push(p);
  }
  return out.sort();
}

interface Run {
  str: string;
  line: TextLine;
  /** Largeur / hauteur des caractères : ≈ 1 pour du texte ordinaire, aberrant sur certaines couches OCR. */
  aspect: number;
}

async function readPdf(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 } as never).promise;
  const pages: Run[][] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const runs: Run[] = [];
    for (const it of content.items as { str?: string; transform?: number[]; width?: number }[]) {
      if (!it.str?.trim() || !it.transform) continue;
      const [a, b, c, d, e, f] = it.transform;
      runs.push({
        str: it.str,
        line: {
          origin: [e, f],
          angle: Math.round((Math.atan2(b, a) * 180) / Math.PI),
          width: it.width ?? 0,
          fontSize: Math.hypot(c, d) || Math.hypot(a, b),
        },
        aspect: Math.hypot(a, b) / (Math.hypot(c, d) || 1),
      });
    }
    pages.push(runs);
  }
  await pdf.cleanup?.();
  return pages;
}

const words = (runs: Run[]) => runs.map((r) => r.str).join(" ").split(/\s+/).filter(Boolean);

/** Mots de `before` absents de `after` (multiensemble). */
function lostWords(before: string[], after: string[]): string[] {
  const left = new Map<string, number>();
  for (const w of after) left.set(w, (left.get(w) ?? 0) + 1);
  const lost: string[] = [];
  for (const w of before) {
    const n = left.get(w) ?? 0;
    if (n > 0) left.set(w, n - 1);
    else lost.push(w);
  }
  return lost;
}

async function fieldCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  try {
    return doc.getForm().getFields().length;
  } catch {
    return -1;
  }
}

interface Row {
  file: string;
  kb: number;
  pages: number;
  kind: string;
  fields: number;
  edit: string;
  compress: string;
  merge: string;
  problems: string[];
}

const rows: Row[] = [];

async function check(file: string): Promise<Row> {
  const bytes = new Uint8Array(readFileSync(file));
  const raw = new TextDecoder("latin1").decode(bytes);
  const row: Row = { file: relative(DIR!, file), kb: Math.round(bytes.length / 1024), pages: 0, kind: "", fields: 0, edit: "—", compress: "—", merge: "—", problems: [] };
  const signed = /\/ByteRange\s*\[/.test(raw);
  if (/\/Encrypt\b/.test(raw)) row.kind = "chiffré";

  let before: Run[][];
  try {
    before = await readPdf(bytes);
  } catch (e) {
    row.kind = String((e as Error).name).includes("Password") ? "mot de passe" : "illisible";
    row.problems.push(`lecture : ${(e as Error).message}`);
    return row;
  }
  row.pages = before.length;
  const textPages = before.filter((p) => p.length >= 3).length;
  row.kind = [row.kind, signed ? "signé" : "", textPages === 0 ? "scan" : textPages < before.length ? "mixte" : "texte"].filter(Boolean).join(", ");
  if (row.kind.startsWith("chiffré")) {
    // L'application réenregistre les PDF chiffrés en images (pdf-lib ne sait pas les réécrire).
    row.edit = row.compress = row.merge = "en images";
    return row;
  }
  try {
    row.fields = await fieldCount(bytes);
  } catch (e) {
    row.problems.push(`pdf-lib ne l'ouvre pas : ${(e as Error).message}`);
    return row;
  }
  const allWords = before.flatMap(words);

  // 1. « Modifier le texte » : remplace le plus long fragment horizontal, aux proportions ordinaires,
  //    de la première page qui en a un (les couches OCR étirées, ex. Adobe Scan, ne sont pas éditées).
  const editable = (r: Run) => r.line.angle === 0 && r.str.trim().length >= 4 && r.aspect > 0.5 && r.aspect < 2;
  const pageIndex = before.findIndex((p) => p.some(editable));
  if (pageIndex >= 0) {
    const target = before[pageIndex].filter(editable).sort((a, b) => b.str.length - a.str.length)[0];
    const ids = before.map((_, i) => `p${i}`);
    const [x, y] = target.line.origin;
    const fs = target.line.fontSize;
    const anns: Annotation[] = [
      { id: "cover", pageId: ids[pageIndex], kind: "whiteout", rect: [x - 1, y - fs * 0.3, x + target.line.width + 1, y + fs], color: "#ffffff", opacity: 1, width: 0, fill: true, removeText: target.line } as Annotation,
      { id: "new", pageId: ids[pageIndex], kind: "text", origin: [x, y], text: "PAPERASSE-TEST", fontKey: "std:Helvetica", fontSize: fs, color: "#000000", opacity: 1, rotation: 0 } as Annotation,
    ];
    try {
      const out = await exportPdf(bytes, ids, anns);
      const after = await readPdf(out);
      const pageAfter = after[pageIndex];
      const stillThere = pageAfter.some((r) => r.str.includes(target.str.trim()));
      // Mots attendus après : tout, sauf ceux du fragment remplacé.
      const expected = lostWords(allWords, target.str.split(/\s+/).filter(Boolean));
      const lost = lostWords(expected, after.flatMap(words));
      row.edit = stillThere ? "masqué seulement" : "retiré";
      if (!pageAfter.some((r) => r.str.includes("PAPERASSE-TEST"))) row.problems.push("modifier : le nouveau texte n'est pas lisible");
      if (after.length !== before.length) row.problems.push(`modifier : ${before.length} → ${after.length} pages`);
      if (lost.length) {
        row.edit += `, ${lost.length} mot(s) perdu(s)`;
        row.problems.push(`modifier : mots perdus ${JSON.stringify(lost.slice(0, 8))}`);
      }
      const f = await fieldCount(out);
      if (f !== row.fields) row.problems.push(`modifier : champs ${row.fields} → ${f}`);
    } catch (e) {
      row.edit = "erreur";
      row.problems.push(`modifier : ${(e as Error).message}`);
    }
  } else row.edit = "pas de texte";

  // 2. Compression sans perte.
  try {
    const { bytes: out } = await compressPdf(bytes, "lossless");
    const after = await readPdf(out);
    const lost = lostWords(allWords, after.flatMap(words));
    const gain = Math.round((1 - out.length / bytes.length) * 100);
    row.compress = `${gain} %`;
    if (after.length !== before.length) row.problems.push(`compression : ${before.length} → ${after.length} pages`);
    if (lost.length) row.problems.push(`compression : ${lost.length} mot(s) perdu(s)`);
    const f = await fieldCount(out);
    if (f !== row.fields) row.problems.push(`compression : champs ${row.fields} → ${f}`);
  } catch (e) {
    row.compress = "erreur";
    row.problems.push(`compression : ${(e as Error).message}`);
  }

  // 3. Ajout de pages : le fichier inséré dans lui-même après la première page.
  try {
    const ids = before.map((_, i) => `p${i}`);
    const r = await insertFiles(bytes, ids, [{ kind: "pdf", bytes }], 0);
    const after = await readPdf(r.bytes);
    row.merge = after.length === before.length * 2 ? "ok" : `${after.length} pages`;
    if (after.length !== before.length * 2) row.problems.push(`ajout : ${after.length} pages au lieu de ${before.length * 2}`);
    const lost = lostWords([...allWords, ...allWords], after.flatMap(words));
    if (lost.length) row.problems.push(`ajout : ${lost.length} mot(s) perdu(s)`);
  } catch (e) {
    row.merge = "erreur";
    row.problems.push(`ajout : ${(e as Error).message}`);
  }
  return row;
}

function writeReport() {
  const ok = rows.filter((r) => !r.problems.length).length;
  const count = (k: string) => rows.filter((r) => r.kind.includes(k)).length;
  const lines = [
    `# Corpus — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
    "",
    `${rows.length} PDF · ${ok} sans problème · ${rows.length - ok} avec problème(s)`,
    `Texte ${count("texte")} · mixte ${count("mixte")} · scan ${count("scan")} · signé ${count("signé")} · chiffré ${count("chiffré")} · avec champs ${rows.filter((r) => r.fields > 0).length}`,
    `Modifier le texte : retiré ${rows.filter((r) => r.edit.startsWith("retiré")).length}, masqué seulement ${rows.filter((r) => r.edit.startsWith("masqué")).length}`,
    "",
    "## Problèmes",
    "",
    ...rows.filter((r) => r.problems.length).flatMap((r) => [`- **${r.file}** (${r.kind}, ${r.pages} p.)`, ...r.problems.map((p) => `  - ${p}`)]),
    "",
    "## Tous les fichiers",
    "",
    "| Fichier | Ko | Pages | Type | Champs | Modifier | Compression | Ajout |",
    "|---|---:|---:|---|---:|---|---:|---|",
    ...rows.map((r) => `| ${r.file} | ${r.kb} | ${r.pages} | ${r.kind} | ${r.fields} | ${r.edit} | ${r.compress} | ${r.merge} |`),
    "",
  ];
  writeFileSync(REPORT, lines.join("\n"));
}

describe.skipIf(!DIR)("corpus de vrais PDF", () => {
  const files = DIR ? listPdfs(DIR) : [];
  for (const file of files) {
    it(relative(DIR!, file), { timeout: 180_000 }, async () => {
      const row = await check(file);
      rows.push(row);
      writeReport();
      expect.soft(row.problems).toEqual([]);
    });
  }
});
