import { describe, expect, it } from "vitest";
import { SAVE_FORMATS, imageNames, pageRenderScale } from "./imageExport";

describe("enregistrement d'un scan en images", () => {
  it("PDF proposé en premier", () => expect(SAVE_FORMATS.map((f) => f.id)).toEqual(["pdf", "avif", "webp", "heic", "png", "jpg"]));
  it("pages choisies : leur numéro dans le document", () => expect(imageNames("Scan.pdf", 2, "png", [1, 3])).toEqual(["Scan-1.png", "Scan-3.png"]));
  it("une page : le nom tel quel", () => expect(imageNames("Scan_2026-11-24.pdf", 1, "jpg")).toEqual(["Scan_2026-11-24.jpg"]));
  it("plusieurs pages : un fichier numéroté par page", () =>
    expect(imageNames("Scan 2026-11-24.pdf", 3, "avif")).toEqual(["Scan 2026-11-24-1.avif", "Scan 2026-11-24-2.avif", "Scan 2026-11-24-3.avif"]));
});

describe("résolution des images enregistrées", () => {
  const A4: [number, number] = [595, 842];
  const full = (width: number, height: number) => ({ rect: [0, 0, 595, 842] as [number, number, number, number], width, height });
  it("page de texte : 3000 px sur le grand côté", () => expect(Math.round(842 * pageRenderScale(...A4, []))).toBe(3000));
  it("scan de téléphone : la résolution de la photo, sans agrandissement", () => expect(Math.abs(842 * pageRenderScale(...A4, [full(1555, 2200)]) - 2200)).toBeLessThanOrEqual(1));
  it("photo fine : gardée telle quelle jusqu'à 300 ppp", () => expect(Math.round(842 * pageRenderScale(...A4, [full(2400, 3396)]))).toBe(3396));
  it("photo très fine : ramenée à 300 ppp (fichier raisonnable)", () => expect(pageRenderScale(...A4, [full(4960, 7016)])).toBeCloseTo(300 / 72, 5));
  it("image fine posée sur une page de texte : elle n'est pas réduite sous sa résolution", () =>
    expect(pageRenderScale(...A4, [{ rect: [0, 0, 300, 400], width: 1200, height: 1600 }])).toBeCloseTo(4, 5));
  it("très grand format (plan A0) : sous la limite des canvas", () => {
    const s = pageRenderScale(2384, 3370, []);
    expect(2384 * s * 3370 * s).toBeLessThanOrEqual(16_777_216 + 1);
  });
});
