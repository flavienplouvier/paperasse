import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { analyzeDocument, compositionFindings, flagBlocks, jpegQuality, pageComposition, screenSignals, type BlockStats } from "./forensics";

const STD = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

/** En-tête JPEG minimal (DQT + SOF0) à la qualité IJG `q` : suffit pour pdf-lib et l'estimation de qualité. */
function fakeJpeg(q: number, w = 600, h = 600): Uint8Array {
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  const table = STD.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xdb, 0x00, 0x43, 0x00, ...table,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

async function compose(build: (doc: PDFDocument) => Promise<void>) {
  const doc = await PDFDocument.create();
  await build(doc);
  const bytes = await doc.save();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false } as never).promise;
  return { bytes, pdf, OPS: pdfjs.OPS as unknown as Record<string, number> };
}

describe("analyse des scans", () => {
  it("estime la qualité JPEG d'après la table de quantification", () => {
    expect(jpegQuality(fakeJpeg(50))).toBe(50);
    expect(Math.abs(jpegQuality(fakeJpeg(90))! - 90)).toBeLessThanOrEqual(2);
    expect(Math.abs(jpegQuality(fakeJpeg(75))! - 75)).toBeLessThanOrEqual(2);
    expect(jpegQuality(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });

  it("repère un texte tapé sur un cache blanc posé sur un scan", async () => {
    const { pdf, OPS } = await compose(async (doc) => {
      const page = doc.addPage([595, 842]);
      page.drawImage(await doc.embedPng(PNG), { x: 0, y: 0, width: 595, height: 842 });
      page.drawRectangle({ x: 100, y: 500, width: 120, height: 30, color: rgb(1, 1, 1) });
      page.drawText("1 480,00", { x: 105, y: 510, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
    });
    const pc = await pageComposition(pdf, 1, OPS);
    expect(pc.images).toHaveLength(1);
    expect(pc.fills.some((f) => f.color === "#ffffff")).toBe(true);
    const { findings, scanned } = compositionFindings([pc]);
    expect(scanned).toEqual([1]);
    const f = findings.find((x) => x.title.includes("cache blanc"));
    expect(f?.severity).toBe("warning");
    expect(f?.evidence).toContain("1 480,00");
    expect(f?.evidence).toMatch(/35 mm du bord gauche/);
  });

  it("retrouve le texte d'origine masqué sous un rectangle blanc", async () => {
    const { pdf, OPS } = await compose(async (doc) => {
      const page = doc.addPage([595, 842]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      page.drawText("Montant : 1 250,00", { x: 72, y: 700, size: 12, font });
      page.drawRectangle({ x: 60, y: 690, width: 200, height: 30, color: rgb(1, 1, 1) });
    });
    const { findings } = compositionFindings([await pageComposition(pdf, 1, OPS)]);
    const f = findings.find((x) => x.title.includes("masqué"));
    expect(f?.severity).toBe("warning");
    expect(f?.evidence).toContain("Montant : 1 250,00");
  });

  it("distingue un texte remplacé d'un texte réécrit à l'identique", async () => {
    const build = (rewrite: string) =>
      compose(async (doc) => {
        const page = doc.addPage([595, 842]);
        const font = await doc.embedFont(StandardFonts.Helvetica);
        page.drawText("Total : 1 250,00", { x: 72, y: 700, size: 12, font });
        page.drawRectangle({ x: 60, y: 690, width: 200, height: 30, color: rgb(1, 1, 1) });
        page.drawText(rewrite, { x: 72, y: 700, size: 12, font });
      });
    const replaced = await build("Total : 1 480,00");
    const r1 = compositionFindings([await pageComposition(replaced.pdf, 1, replaced.OPS)]).findings;
    expect(r1.find((f) => f.title.includes("remplacé"))?.evidence).toMatch(/1 250,00.*→.*1 480,00/);
    const same = await build("Total : 1 250,00");
    const r2 = compositionFindings([await pageComposition(same.pdf, 1, same.OPS)]).findings;
    expect(r2.map((f) => [f.severity, f.title])).toEqual([["info", "Texte recouvert puis réécrit à l'identique"]]);
  });

  it("voit un scan « compact » (texte vectoriel abondant sur image) comme une information", async () => {
    const { pdf, OPS } = await compose(async (doc) => {
      const page = doc.addPage([595, 842]);
      page.drawImage(await doc.embedPng(PNG), { x: 0, y: 0, width: 595, height: 842 });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (let l = 0; l < 40; l++) page.drawText(`Ligne ${l}`, { x: 72, y: 780 - l * 18, size: 10, font });
    });
    const { findings } = compositionFindings([await pageComposition(pdf, 1, OPS)]);
    expect(findings.map((f) => [f.severity, f.title])).toEqual([["info", "Image de fond et texte vectoriel"]]);
  });

  it("ne signale rien sur une page de texte ordinaire", async () => {
    const { pdf, OPS } = await compose(async (doc) => {
      const page = doc.addPage([595, 842]);
      page.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(1, 1, 1) });
      page.drawText("Bonjour", { x: 72, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
    });
    expect(compositionFindings([await pageComposition(pdf, 1, OPS)]).findings).toEqual([]);
  });

  it("signale des images de qualités différentes sur une même page", async () => {
    const { bytes } = await compose(async (doc) => {
      const page = doc.addPage([595, 842]);
      page.drawImage(await doc.embedJpg(fakeJpeg(60)), { x: 0, y: 0, width: 595, height: 842 });
      page.drawImage(await doc.embedJpg(fakeJpeg(95)), { x: 100, y: 500, width: 100, height: 40 });
    });
    const r = await analyzeDocument(bytes);
    const f = r.findings.find((x) => x.title.includes("qualités différentes"));
    expect(f?.evidence).toMatch(/60.*95|95.*60/);
    expect(r.images.map((i) => i.quality).sort()).toEqual([60, 95]);
  });

  it("regroupe en zones les blocs anormaux (aplat lisse et recompression)", () => {
    const cols = 40;
    const rows = 40;
    const n = cols * rows;
    const s: BlockStats = { cols, rows, ela: new Float32Array(n).fill(1), grad: new Float32Array(n).fill(1), noise: new Float32Array(n).fill(3), mean: new Float32Array(n).fill(230) };
    // Aplat lisse : 8 × 3 blocs sans bruit.
    for (let r = 10; r < 13; r++) for (let c = 5; c < 13; c++) s.noise[r * cols + c] = 0;
    // Contenu (texte) sur une bande, dont une zone recompressée différemment.
    for (let r = 25; r < 35; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        s.mean[i] = 120;
        s.grad[i] = 10;
        s.ela[i] = 2 + (c % 3) * 0.2;
      }
    for (let r = 28; r < 31; r++) for (let c = 20; c < 24; c++) s.ela[r * cols + c] = 25;
    const { zones, ratio } = flagBlocks(s);
    const smooth = zones.find((z) => z.kind === "smooth");
    const ela = zones.find((z) => z.kind === "ela");
    expect(smooth).toMatchObject({ c0: 5, c1: 12, r0: 10, r1: 12, blocks: 24 });
    expect(ela).toMatchObject({ c0: 20, c1: 23, r0: 28, r1: 30, blocks: 12 });
    expect(ratio).toBeCloseTo(36 / n, 5);
  });

  it("n'applique pas l'ELA à une image sans perte", () => {
    const cols = 40;
    const n = cols * cols;
    const s: BlockStats = { cols, rows: cols, ela: new Float32Array(n).fill(2), grad: new Float32Array(n).fill(10), noise: new Float32Array(n).fill(3), mean: new Float32Array(n).fill(120) };
    for (let r = 5; r < 9; r++) for (let c = 5; c < 9; c++) s.ela[r * cols + c] = 30;
    expect(flagBlocks(s).zones.length).toBe(1);
    expect(flagBlocks(s, { ela: false }).zones).toEqual([]);
  });

  it("reconnaît une capture d'écran, pas un scan nettoyé ni un scan grainé", () => {
    const page = (noise: number, fringe?: { edge: number; flat: number }): BlockStats => {
      const n = 1600;
      return { cols: 40, rows: 40, ela: new Float32Array(n), grad: new Float32Array(n).fill(1), noise: new Float32Array(n).fill(noise), mean: new Float32Array(n).fill(250), fringe };
    };
    // Capture collée à 72 ppp : aucun grain + résolution d'écran.
    expect(screenSignals({ stats: page(0), width: 1240, height: 1754, dpi: 72 }).likely).toBe(true);
    // Capture plein écran : dimensions d'écran.
    expect(screenSignals({ stats: page(0), width: 1920, height: 1080, dpi: 200 }).signals.join()).toMatch(/1920 × 1080/);
    // Lissage ClearType à franges colorées.
    expect(screenSignals({ stats: page(0, { edge: 60, flat: 0 }), width: 2480, height: 3508, dpi: 300 }).likely).toBe(true);
    // Scan nettoyé (fond blanc pur) à 300 ppp : un seul signal, pas une capture.
    expect(screenSignals({ stats: page(0), width: 2480, height: 3508, dpi: 300 }).likely).toBe(false);
    // Scan grainé à basse résolution : pas une capture.
    expect(screenSignals({ stats: page(3), width: 1240, height: 1754, dpi: 100 }).likely).toBe(false);
  });

  it("ne voit pas d'aplat sur un scan au fond saturé (papier blanc pur partout)", () => {
    const n = 1600;
    const s: BlockStats = { cols: 40, rows: 40, ela: new Float32Array(n).fill(1), grad: new Float32Array(n).fill(0), noise: new Float32Array(n).fill(0), mean: new Float32Array(n).fill(255) };
    expect(flagBlocks(s).zones).toEqual([]);
  });
});
