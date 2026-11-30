import type { Candidate } from "./compress";
import { BLOCK, type BlockStats, type PixelAnalyzer, type Zone } from "./forensics";

/**
 * Analyse des pixels d'une image numérisée, dans le navigateur (canvas) :
 * niveau d'erreur de recompression JPEG (ELA), contours et bruit par bloc,
 * puis carte de chaleur des zones anormales.
 */

const MAX_PIXELS = 40_000_000;
const ELA_QUALITY = 0.9;
const HEATMAP_WIDTH = 640;

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
const ctx2d = (c: AnyCanvas) => c.getContext("2d", { willReadFrequently: true }) as Ctx;

async function toBlob(c: AnyCanvas, type: string, quality?: number): Promise<Blob> {
  if ("convertToBlob" in c) return c.convertToBlob({ type, quality });
  return new Promise((res, rej) => (c as HTMLCanvasElement).toBlob((b) => (b ? res(b) : rej(new Error("toBlob"))), type, quality));
}

/** Dessine l'image (JPEG d'origine ou pixels décodés) dans un canvas à sa taille réelle. */
async function draw(c: Candidate): Promise<AnyCanvas | undefined> {
  const { width: w, height: h } = c;
  const canvas = makeCanvas(w, h);
  const ctx = ctx2d(canvas);
  const src = c.source;
  if ("jpeg" in src) {
    try {
      const bmp = await createImageBitmap(new Blob([src.jpeg as BlobPart], { type: "image/jpeg" }));
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
    } catch {
      return undefined; // JPEG CMJN ou corrompu
    }
    return canvas;
  }
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const ch = src.channels;
  for (let i = 0, j = 0; i < w * h; i++, j += ch) {
    const k = i * 4;
    d[k] = src.pixels[j];
    d[k + 1] = ch === 3 ? src.pixels[j + 1] : src.pixels[j];
    d[k + 2] = ch === 3 ? src.pixels[j + 2] : src.pixels[j];
    d[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function luma(d: Uint8ClampedArray, n: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0, k = 0; i < n; i++, k += 4) out[i] = 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
  return out;
}

export const pixelAnalyzer: PixelAnalyzer = async (c) => {
  const { width: w, height: h } = c;
  if (w * h > MAX_PIXELS) return undefined;
  const canvas = await draw(c);
  if (!canvas) return undefined;
  const n = w * h;
  const rgba = ctx2d(canvas).getImageData(0, 0, w, h).data;
  const L = luma(rgba, n);

  // Recompression JPEG à qualité connue, puis relecture.
  const bmp = await createImageBitmap(await toBlob(canvas, "image/jpeg", ELA_QUALITY));
  const again = makeCanvas(w, h);
  ctx2d(again).drawImage(bmp, 0, 0);
  bmp.close();
  const L2 = luma(ctx2d(again).getImageData(0, 0, w, h).data, n);

  const cols = Math.ceil(w / BLOCK);
  const rows = Math.ceil(h / BLOCK);
  const nb = cols * rows;
  const ela = new Float32Array(nb);
  const grad = new Float32Array(nb);
  const noise = new Float32Array(nb);
  const mean = new Float32Array(nb);
  const count = new Float32Array(nb);
  for (let y = 0; y < h; y++) {
    const row = ((y / BLOCK) | 0) * cols;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const b = row + ((x / BLOCK) | 0);
      const v = L[i];
      mean[b] += v;
      ela[b] += Math.abs(v - L2[i]);
      if (x + 1 < w) grad[b] += Math.abs(L[i + 1] - v);
      if (y + 1 < h) grad[b] += Math.abs(L[i + w] - v);
      if (x > 0 && y > 0 && x + 1 < w && y + 1 < h) noise[b] += Math.abs(v - (L[i - 1] + L[i + 1] + L[i - w] + L[i + w]) / 4);
      count[b]++;
    }
  }
  // Chroma sur les contours nets et sur les fonds clairs unis (une ligne et une colonne sur deux).
  const edgeHist = new Uint32Array(256);
  const flatHist = new Uint32Array(256);
  for (let y = 0; y + 1 < h; y += 2) {
    for (let x = 0; x + 1 < w; x += 2) {
      const i = y * w + x;
      const g = Math.abs(L[i + 1] - L[i]) + Math.abs(L[i + w] - L[i]);
      const k = i * 4;
      const chroma = Math.max(rgba[k], rgba[k + 1], rgba[k + 2]) - Math.min(rgba[k], rgba[k + 1], rgba[k + 2]);
      if (g > 80) edgeHist[chroma]++;
      else if (g < 4 && L[i] > 200) flatHist[chroma]++;
    }
  }
  const histMedian = (hist: Uint32Array) => {
    const total = hist.reduce((a, v) => a + v, 0);
    let acc = 0;
    for (let v = 0; v < 256; v++) if ((acc += hist[v]) * 2 >= total) return v;
    return 0;
  };
  const fringe = { edge: histMedian(edgeHist), flat: histMedian(flatHist) };

  for (let b = 0; b < nb; b++) {
    const k = count[b] || 1;
    mean[b] /= k;
    ela[b] /= k;
    grad[b] /= k;
    noise[b] /= k;
  }
  const stats: BlockStats = { cols, rows, ela, grad, noise, mean, fringe };

  const heatmap = async (zones: Zone[], flags: Uint8Array): Promise<Uint8Array | undefined> => {
    const scale = Math.min(1, HEATMAP_WIDTH / w);
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const out = makeCanvas(tw, th);
    const ctx = ctx2d(out);
    try {
      ctx.filter = "grayscale(1) contrast(0.85)";
    } catch {
      /* filtre non pris en charge : image en couleur */
    }
    ctx.drawImage(canvas, 0, 0, tw, th);
    ctx.filter = "none";
    const bs = BLOCK * scale;
    for (let b = 0; b < nb; b++) {
      if (!flags[b]) continue;
      ctx.fillStyle = flags[b] === 1 ? "rgba(220, 38, 38, 0.45)" : "rgba(245, 158, 11, 0.5)";
      ctx.fillRect((b % cols) * bs, ((b / cols) | 0) * bs, Math.ceil(bs), Math.ceil(bs));
    }
    ctx.lineWidth = 2;
    for (const z of zones) {
      ctx.strokeStyle = z.kind === "ela" ? "#b91c1c" : "#b45309";
      ctx.strokeRect(z.c0 * bs - 2, z.r0 * bs - 2, (z.c1 - z.c0 + 1) * bs + 4, (z.r1 - z.r0 + 1) * bs + 4);
    }
    return new Uint8Array(await (await toBlob(out, "image/png")).arrayBuffer());
  };

  return { stats, heatmap };
};
