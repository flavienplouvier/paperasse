import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, type PDFObject } from "pdf-lib";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { IDENTITY, apply, mul, type Matrix } from "./pdfContent";
import { imageCandidate, imageDisplaySizes, type Candidate } from "./compress";
import { finalizeReport, structuralAnalysis, type AnalysisParts, type Finding, type ImageAnalysis, type IntegrityReport, type Severity } from "./tamper";
import { t } from "../i18n";
import { buildLines, contentFindings, type Tok } from "./contentChecks";
import type { OcrWord } from "./ocrLayer";

/**
 * Analyse approfondie d'un PDF, en particulier des documents numérisés :
 *
 * 1. Composition de chaque page (ordre de dessin pdf.js) : texte caché sous un
 *    rectangle blanc, texte tapé sur un cache posé sur un scan, image incrustée,
 *    texte ajouté par-dessus un scan.
 * 2. Images : qualité JPEG estimée d'après les tables de quantification, et
 *    images de qualités différentes sur une même page.
 * 3. Pixels (fourni par l'appelant, dans le navigateur) : analyse du niveau
 *    d'erreur de recompression (ELA) et zones parfaitement lisses dans un scan.
 *
 * Tout reste un faisceau d'indices : un tampon, une signature apposée ou une
 * mention manuscrite numérique produisent légitimement les mêmes traces.
 */

// --------------------------------------------------------------- géométrie

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxOf(m: Matrix, x0: number, y0: number, x1: number, y1: number): Box {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
function inter(a: Box, b: Box): Box {
  return { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
}
/** Part de `inner` contenue dans `outer` (0–1). */
const covered = (inner: Box, outer: Box) => (area(inner) ? area(inter(inner, outer)) / area(inner) : 0);

function isWhite(hex: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return !!m && [m[1], m[2], m[3]].every((c) => parseInt(c, 16) >= 0xf0);
}

// --------------------------------------------------------------- composition des pages

export interface TextRun {
  box: Box;
  text: string;
  visible: boolean;
  order: number;
}
export interface Fill {
  box: Box;
  color: string;
  order: number;
}
export interface Img {
  box: Box;
  name: string;
  order: number;
}
export interface PageComposition {
  page: number;
  view: Box;
  images: Img[];
  fills: Fill[];
  texts: TextRun[];
}

type Glyph = { unicode?: string; width?: number; isSpace?: boolean } | number | null;

/** Parcourt la liste d'opérations pdf.js d'une page et relève images, aplats et texte, dans l'ordre de dessin. */
export async function pageComposition(pdf: PDFDocumentProxy, pageNumber: number, OPS: Record<string, number>): Promise<PageComposition> {
  const page = await pdf.getPage(pageNumber);
  const [vx0, vy0, vx1, vy1] = page.view;
  const list = await page.getOperatorList();
  const images: Img[] = [];
  const fills: Fill[] = [];
  const texts: TextRun[] = [];
  const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].filter((n) => n !== undefined));
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup].filter((n) => n !== undefined));

  type State = { ctm: Matrix; fill: string; render: number };
  let st: State = { ctm: IDENTITY, fill: "#000000", render: 0 };
  const stack: State[] = [];
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;
  let fontSize = 0;
  let leading = 0;
  let hscale = 1;
  let charSp = 0;
  let wordSp = 0;
  let rise = 0;
  const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
  const toMatrix = (a: unknown): Matrix => Array.from(a as ArrayLike<number>).slice(0, 6) as Matrix;

  const show = (glyphs: Glyph[], order: number) => {
    let width = 0;
    let text = "";
    for (const g of glyphs) {
      if (typeof g === "number") width -= (g / 1000) * fontSize * hscale;
      else if (g) {
        width += (((g.width ?? 0) / 1000) * fontSize + charSp + (g.isSpace ? wordSp : 0)) * hscale;
        text += g.unicode ?? "";
      }
    }
    const fs = Math.abs(fontSize) || 1;
    if (text.trim()) {
      const box = boxOf(mul(tm, st.ctm), 0, rise - fs * 0.25, Math.max(width, 0.01), rise + fs * 0.95);
      texts.push({ box, text, visible: st.render % 4 !== 3 && st.render !== 7, order });
    }
    tm = mul(translate(width, 0), tm);
  };

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const a = (list.argsArray[i] ?? []) as unknown[];
    switch (fn) {
      case OPS.save:
        stack.push({ ...st });
        break;
      case OPS.restore:
        st = stack.pop() ?? st;
        break;
      case OPS.transform:
        st.ctm = mul(toMatrix(a), st.ctm);
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...st });
        if (a[0]) st.ctm = mul(toMatrix(a[0]), st.ctm);
        break;
      case OPS.paintFormXObjectEnd:
        st = stack.pop() ?? st;
        break;
      case OPS.setFillRGBColor:
        st.fill = String(a[0]);
        break;
      case OPS.setTextRenderingMode:
        st.render = Number(a[0]) || 0;
        break;
      case OPS.constructPath: {
        const mm = a[2] as ArrayLike<number> | undefined;
        if (fillOps.has(a[0] as number) && mm && mm.length >= 4) fills.push({ box: boxOf(st.ctm, mm[0], mm[1], mm[2], mm[3]), color: st.fill, order: i });
        break;
      }
      case OPS.beginText:
        tm = tlm = IDENTITY;
        break;
      case OPS.setTextMatrix:
        tm = tlm = toMatrix(Array.isArray(a[0]) || ArrayBuffer.isView(a[0]) ? a[0] : a);
        break;
      case OPS.moveText:
        tlm = mul(translate(Number(a[0]), Number(a[1])), tlm);
        tm = tlm;
        break;
      case OPS.setLeadingMoveText:
        leading = -Number(a[1]);
        tlm = mul(translate(Number(a[0]), Number(a[1])), tlm);
        tm = tlm;
        break;
      case OPS.nextLine:
        tlm = mul(translate(0, -leading), tlm);
        tm = tlm;
        break;
      case OPS.setLeading:
        leading = Number(a[0]);
        break;
      case OPS.setFont:
        fontSize = Number(a[1]) || 0;
        break;
      case OPS.setHScale:
        hscale = Number(a[0]) / 100;
        break;
      case OPS.setCharSpacing:
        charSp = Number(a[0]);
        break;
      case OPS.setWordSpacing:
        wordSp = Number(a[0]);
        break;
      case OPS.setTextRise:
        rise = Number(a[0]);
        break;
      case OPS.nextLineShowText:
        tlm = mul(translate(0, -leading), tlm);
        tm = tlm;
        show(a[0] as Glyph[], i);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        show(a[0] as Glyph[], i);
        break;
      default:
        if (imageOps.has(fn)) images.push({ box: boxOf(st.ctm, 0, 0, 1, 1), name: typeof a[0] === "string" ? a[0] : "inline", order: i });
    }
  }
  return { page: pageNumber, view: { x0: vx0, y0: vy0, x1: vx1, y1: vy1 }, images, fills, texts };
}

/** Position lisible : millimètres depuis le bord gauche et le haut de la page. */
function where(b: Box, view: Box): string {
  const mm = (pt: number) => Math.round((pt * 25.4) / 72);
  return t("à {x} mm du bord gauche, {y} mm du haut ({w} × {h} mm)", {
    x: mm(b.x0 - view.x0),
    y: mm(view.y1 - b.y1),
    w: mm(b.x1 - b.x0),
    h: mm(b.y1 - b.y0),
  });
}

const quote = (s: string) => `« ${s.trim().replace(/\s+/g, " ").slice(0, 80)} »`;

/** Indices tirés de la composition des pages, regroupés par type. */
export function compositionFindings(pages: PageComposition[]): { findings: Finding[]; scanned: number[] } {
  const groups = new Map<string, { severity: Severity; title: string; detail: string; items: string[] }>();
  const push = (key: string, severity: Severity, title: string, detail: string, item: string) => {
    const g = groups.get(key) ?? { severity, title, detail, items: [] };
    g.items.push(item);
    groups.set(key, g);
  };
  const scanned: number[] = [];

  for (const pc of pages) {
    const pageArea = area(pc.view);
    const p = t("p. {n}", { n: pc.page });
    const whites = pc.fills.filter((f) => isWhite(f.color) && area(f.box) > 4 && area(f.box) < pageArea * 0.5);

    // Texte présent dans le fichier mais recouvert par un rectangle blanc dessiné après lui.
    const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
    for (const f of whites) {
      const hidden = pc.texts.filter((tx) => tx.order < f.order && covered(tx.box, f.box) >= 0.8);
      if (!hidden.length) continue;
      const before = hidden.map((h) => h.text).join(" ");
      const after = pc.texts.filter((tx) => tx.visible && tx.order > f.order && covered(tx.box, f.box) >= 0.6);
      const now = after.map((h) => h.text).join(" ");
      const overImage = pc.images.some((im) => im.order > f.order && (covered(im.box, f.box) >= 0.5 || covered(f.box, im.box) >= 0.5));
      if (after.length && norm(now) === norm(before)) {
        push(
          "hiddenSame",
          "info",
          t("Texte recouvert puis réécrit à l'identique"),
          t("Un texte est recouvert d'un rectangle blanc puis réécrit à l'identique au même endroit. Fréquent chez certains logiciels de mise en page ; sans incidence sur le contenu."),
          `${p} : ${quote(before)} ${where(f.box, pc.view)}`,
        );
      } else if (after.length) {
        push(
          "replaced",
          "warning",
          t("Texte masqué puis remplacé"),
          t("Un texte d'origine, toujours présent dans le fichier, est recouvert d'un rectangle blanc et un autre texte est écrit par-dessus. Comparez l'ancien et le nouveau contenu."),
          `${p} : ${quote(before)} → ${quote(now)} ${where(f.box, pc.view)}`,
        );
      } else {
        push(
          "hidden",
          "warning",
          t("Texte masqué sous un rectangle blanc"),
          t("Du texte est toujours présent dans le fichier mais recouvert par un rectangle blanc : il est invisible à l'écran, pas supprimé. C'est le contenu d'origine de la zone masquée."),
          `${p} : ${quote(before)} ${where(f.box, pc.view)}${overImage ? t(" ; une image est posée par-dessus") : ""}`,
        );
      }
    }

    // Page numérisée : une image principale couvre au moins la moitié de la page.
    const main = [...pc.images].sort((a, b) => area(b.box) - area(a.box))[0];
    if (!main || area(main.box) < pageArea * 0.5) continue;
    scanned.push(pc.page);

    const onScan = (b: Box) => covered(b, main.box) >= 0.8;
    const covers = whites.filter((f) => f.order > main.order && onScan(f.box) && area(f.box) < area(main.box) * 0.3);
    const visible = pc.texts.filter((tx) => tx.visible && tx.order > main.order && onScan(tx.box));
    const typedOnCover = new Set<TextRun>();

    for (const f of covers) {
      const typed = visible.filter((tx) => tx.order > f.order && covered(tx.box, f.box) >= 0.6);
      typed.forEach((tx) => typedOnCover.add(tx));
      if (typed.length) {
        push(
          "typedOnCover",
          "warning",
          t("Texte tapé sur un cache blanc posé sur le scan"),
          t("Une zone de l'image numérisée a été recouverte d'un rectangle blanc, puis du texte a été écrit par-dessus. C'est la méthode classique pour remplacer une valeur sur un document scanné."),
          `${p} : ${quote(typed.map((tx) => tx.text).join(" "))} ${where(f.box, pc.view)}`,
        );
      } else {
        push(
          "cover",
          "notice",
          t("Rectangle blanc posé sur le scan"),
          t("Une zone de l'image numérisée est masquée par un rectangle blanc ajouté après coup."),
          `${p} : ${where(f.box, pc.view)}`,
        );
      }
    }

    const added = visible.filter((tx) => !typedOnCover.has(tx));
    if (added.length > 30) {
      // Beaucoup de texte vectoriel sur une image pleine page : scan « compact » (texte
      // reconstitué par le scanner) ou document à fond graphique, pas un ajout ponctuel.
      push(
        "mrc",
        "info",
        t("Image de fond et texte vectoriel"),
        t("Le texte de la page est du texte vectoriel posé sur une image pleine page : scan « compact » (texte reconstitué par le logiciel de numérisation) ou document à fond graphique. Un ajout éventuel ne peut pas être distingué automatiquement du reste du texte."),
        t("{p} ({n} fragments)", { p, n: added.length }),
      );
    } else if (added.length) {
      push(
        "textOnScan",
        "notice",
        t("Texte ajouté par-dessus le scan"),
        t("Du texte numérique visible est écrit sur l'image numérisée. Normal pour une mention, une signature ou un tampon ajoutés ; à vérifier s'il remplace une information du document."),
        `${p} : ${added
          .slice(0, 6)
          .map((tx) => `${quote(tx.text)} ${where(tx.box, pc.view)}`)
          .join(" ; ")}${added.length > 6 ? t(" ; et {n} autre(s)", { n: added.length - 6 }) : ""}`,
      );
    }

    for (const im of pc.images) {
      if (im === main || im.order < main.order || !onScan(im.box) || area(im.box) > area(main.box) * 0.5) continue;
      push(
        "inlay",
        "notice",
        t("Image incrustée sur le scan"),
        t("Une seconde image est posée sur l'image numérisée. Normal pour une signature ou un tampon ; suspect si elle recouvre un montant, une date ou un nom."),
        `${p} : ${where(im.box, pc.view)}`,
      );
    }
  }

  const findings = [...groups.values()].map((g) => ({
    severity: g.severity,
    title: g.title,
    detail: g.detail,
    evidence: g.items.slice(0, 12).join("  |  ") + (g.items.length > 12 ? t("  |  et {n} autre(s)", { n: g.items.length - 12 }) : ""),
  }));
  return { findings, scanned };
}

// --------------------------------------------------------------- JPEG

/** Table de quantification de luminance de référence (norme JPEG, annexe K). */
const STD_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const STD_SUM = STD_LUMA.reduce((s, v) => s + v, 0);

/**
 * Qualité JPEG estimée (1–100, échelle IJG) d'après la table de quantification
 * de luminance. Indépendante de l'ordre des coefficients.
 */
export function jpegQuality(jpeg: Uint8Array): number | undefined {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 4 <= jpeg.length) {
    if (jpeg[i] !== 0xff) return undefined;
    const marker = jpeg[i + 1];
    if (marker === 0xd9 || marker === 0xda) return undefined; // fin ou début des données
    const len = (jpeg[i + 2] << 8) | jpeg[i + 3];
    if (marker === 0xdb) {
      let j = i + 4;
      const end = i + 2 + len;
      while (j < end) {
        const pq = jpeg[j] >> 4;
        const tq = jpeg[j] & 0x0f;
        const size = pq ? 128 : 64;
        if (tq === 0) {
          let sum = 0;
          for (let k = 0; k < 64; k++) sum += pq ? (jpeg[j + 1 + 2 * k] << 8) | jpeg[j + 2 + 2 * k] : jpeg[j + 1 + k];
          const scale = (sum * 100) / STD_SUM;
          const q = scale <= 100 ? (200 - scale) / 2 : 5000 / scale;
          return Math.max(1, Math.min(100, Math.round(q)));
        }
        j += 1 + size;
      }
    }
    i += 2 + len;
  }
  return undefined;
}

// --------------------------------------------------------------- pixels : statistiques par bloc

export const BLOCK = 16;

/** Statistiques par bloc de BLOCK × BLOCK pixels, calculées par l'analyseur de pixels. */
export interface BlockStats {
  cols: number;
  rows: number;
  /** Erreur moyenne de recompression JPEG (ELA). */
  ela: Float32Array;
  /** Gradient moyen (quantité de contours). */
  grad: Float32Array;
  /** Bruit moyen (écart au voisinage). */
  noise: Float32Array;
  /** Luminance moyenne (0–255). */
  mean: Float32Array;
  /** Chroma médiane (max − min des canaux) sur les contours nets et sur les fonds clairs unis. */
  fringe?: { edge: number; flat: number };
}

/** Définitions d'écran courantes (paires exactes, pour ne pas confondre avec les tailles de photo). */
const SCREEN_PAIRS = new Set(
  [
    [1024, 768], [1280, 720], [1280, 800], [1280, 1024], [1360, 768], [1366, 768], [1440, 900], [1536, 864], [1600, 900], [1680, 1050],
    [1920, 1080], [1920, 1200], [2560, 1080], [2560, 1440], [2560, 1600], [2880, 1800], [3024, 1964], [3440, 1440], [3456, 2234], [3840, 2160],
  ].flatMap(([w, h]) => [`${w}x${h}`, `${h}x${w}`]),
);

/**
 * Signaux d'une image d'écran (capture ou rendu numérique) plutôt que d'un scan.
 * Il faut l'absence de grain de papier ET au moins un autre signal, pour ne
 * pas confondre avec un scan simplement nettoyé.
 */
export function screenSignals(o: { stats: BlockStats; width: number; height: number; dpi?: number }): { likely: boolean; signals: string[] } {
  const s = o.stats;
  const light: number[] = [];
  for (let i = 0; i < s.cols * s.rows; i++) if (s.mean[i] > 200 && s.grad[i] < 6) light.push(s.noise[i]);
  const grain = median(light);
  const noGrain = light.length > 50 && grain < 0.35;
  const lowDpi = o.dpi !== undefined && o.dpi > 0 && o.dpi < 110;
  const screenSize = SCREEN_PAIRS.has(`${o.width}x${o.height}`);
  const fringe = !!s.fringe && s.fringe.flat < 8 && s.fringe.edge - s.fringe.flat > 20;
  const signals: string[] = [];
  if (noGrain) signals.push(t("aucun grain de papier (bruit médian {n})", { n: grain.toFixed(2) }));
  if (lowDpi) signals.push(t("résolution d'écran ({dpi} ppp)", { dpi: o.dpi! }));
  if (screenSize) signals.push(t("dimensions d'écran ({w} × {h} px)", { w: o.width, h: o.height }));
  if (fringe) signals.push(t("lettres lissées à franges colorées, typiques de l'affichage à l'écran"));
  return { likely: noGrain && (lowDpi || screenSize || fringe), signals };
}

export interface Zone {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  kind: "ela" | "smooth";
  blocks: number;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/**
 * Repère les blocs anormaux et les regroupe en zones :
 * - « ela » : erreur de recompression très supérieure à celle des blocs de
 *   contenu comparable (zone recompressée différemment du reste) ;
 * - « smooth » : zone claire parfaitement lisse sur un scan dont le papier est
 *   bruité (aplat numérique ajouté).
 */
export function flagBlocks(s: BlockStats, opts: { ela?: boolean } = {}): { flags: Uint8Array; zones: Zone[]; ratio: number } {
  const n = s.cols * s.rows;
  const flags = new Uint8Array(n); // 1 = ela, 2 = lisse

  // ELA relative au contenu : erreur / (contours + 1), comparée par score robuste.
  const rel = new Float32Array(n);
  const content: number[] = [];
  for (let i = 0; i < n; i++) {
    rel[i] = s.ela[i] / (s.grad[i] + 1);
    if (s.mean[i] < 250) content.push(rel[i]);
  }
  // L'ELA n'a de sens que pour une image déjà compressée en JPEG.
  if (opts.ela !== false && content.length > 50) {
    const med = median(content);
    const mad = median(content.map((v) => Math.abs(v - med))) * 1.4826 + 1e-3;
    for (let i = 0; i < n; i++) if (s.mean[i] < 250 && (rel[i] - med) / mad > 6 && s.ela[i] > 1.5) flags[i] = 1;
  }

  // Zones lisses : seulement si le papier du scan est bruité et non saturé.
  const light: number[] = [];
  const lightMean: number[] = [];
  for (let i = 0; i < n; i++)
    if (s.mean[i] > 180 && s.grad[i] < 6) {
      light.push(s.noise[i]);
      lightMean.push(s.mean[i]);
    }
  const paperNoise = median(light);
  if (light.length > 50 && paperNoise > 1 && median(lightMean) < 248) {
    for (let i = 0; i < n; i++) if (s.mean[i] > 180 && s.grad[i] < 6 && s.noise[i] < paperNoise * 0.25) flags[i] = 2;
  }

  // Composantes connexes (4-voisinage) par type ; on garde les zones d'au moins 6 blocs.
  const seen = new Uint8Array(n);
  const zones: Zone[] = [];
  const keep = new Uint8Array(n);
  for (let start = 0; start < n; start++) {
    if (!flags[start] || seen[start]) continue;
    const kind = flags[start];
    const queue = [start];
    const members: number[] = [];
    seen[start] = 1;
    while (queue.length) {
      const i = queue.pop()!;
      members.push(i);
      const c = i % s.cols;
      const r = (i / s.cols) | 0;
      for (const [dc, dr] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const cc = c + dc;
        const rr = r + dr;
        if (cc < 0 || rr < 0 || cc >= s.cols || rr >= s.rows) continue;
        const j = rr * s.cols + cc;
        if (!seen[j] && flags[j] === kind) {
          seen[j] = 1;
          queue.push(j);
        }
      }
    }
    if (members.length < 6) continue;
    let c0 = Infinity,
      r0 = Infinity,
      c1 = -1,
      r1 = -1;
    for (const i of members) {
      keep[i] = kind;
      const c = i % s.cols;
      const r = (i / s.cols) | 0;
      c0 = Math.min(c0, c);
      r0 = Math.min(r0, r);
      c1 = Math.max(c1, c);
      r1 = Math.max(r1, r);
    }
    zones.push({ c0, r0, c1, r1, kind: kind === 1 ? "ela" : "smooth", blocks: members.length });
  }
  const kept = keep.reduce((a, v) => a + (v ? 1 : 0), 0);
  return { flags: keep, zones: zones.sort((a, b) => b.blocks - a.blocks), ratio: n ? kept / n : 0 };
}

// --------------------------------------------------------------- images du document

export interface PageImage {
  page: number;
  ref: PDFRef;
  candidate: Candidate;
}

/** Images de chaque page (y compris dans les formulaires XObject), dédoublonnées, décodables. */
export function pageImages(doc: PDFDocument, minPixels = 250_000): PageImage[] {
  const out: PageImage[] = [];
  const seen = new Set<string>();
  const visit = (resources: PDFObject | undefined, page: number, depth: number) => {
    const res = doc.context.lookup(resources);
    if (!(res instanceof PDFDict)) return;
    const xobjects = doc.context.lookup(res.get(PDFName.of("XObject")));
    if (!(xobjects instanceof PDFDict)) return;
    for (const [, value] of xobjects.entries()) {
      if (!(value instanceof PDFRef) || seen.has(value.toString())) continue;
      const obj = doc.context.lookup(value);
      if (!(obj instanceof PDFRawStream)) continue;
      const subtype = doc.context.lookup(obj.dict.get(PDFName.of("Subtype")));
      if (subtype === PDFName.of("Image")) {
        seen.add(value.toString());
        const c = imageCandidate(doc, obj);
        if (c && c.width * c.height >= minPixels) out.push({ page, ref: value, candidate: c });
      } else if (subtype === PDFName.of("Form") && depth < 3) {
        seen.add(value.toString());
        visit(obj.dict.get(PDFName.of("Resources")), page, depth + 1);
      }
    }
  };
  doc.getPages().forEach((p, i) => visit(p.node.get(PDFName.of("Resources")) ?? p.node.Resources(), i + 1, 0));
  return out;
}

// --------------------------------------------------------------- orchestration

/** Analyseur de pixels (navigateur) : statistiques par bloc et carte de chaleur. */
export type PixelAnalyzer = (c: Candidate) => Promise<{ stats: BlockStats; heatmap: (zones: Zone[], flags: Uint8Array) => Promise<Uint8Array | undefined> } | undefined>;

export interface DeepOptions {
  /** Document pdf.js déjà ouvert (composition des pages). */
  pdf?: PDFDocumentProxy;
  /** Constantes OPS de pdf.js. */
  ops?: Record<string, number>;
  pixels?: PixelAnalyzer;
  onProgress?: (label: string) => void;
  /** Reconnaissance de texte des pages scannées (indices à partir de 0), pour les contrôles de contenu. */
  ocr?: (pdf: PDFDocumentProxy, indices: number[]) => Promise<Map<number, OcrWord[]>>;
  maxPages?: number;
  maxImages?: number;
  maxOcrPages?: number;
}

/** Analyse complète : structure, composition des pages, images et pixels. */
export async function analyzeDocument(bytes: Uint8Array, o: DeepOptions = {}): Promise<IntegrityReport> {
  const parts: AnalysisParts = await structuralAnalysis(bytes);
  const note = (label: string, value: string) => parts.details.push({ label, value });

  // 1. Composition des pages.
  if (o.pdf && o.ops) {
    const total = Math.min(o.pdf.numPages, o.maxPages ?? 300);
    const pages: PageComposition[] = [];
    for (let p = 1; p <= total; p++) {
      o.onProgress?.(t("Composition des pages : {p} / {n}", { p, n: total }));
      try {
        pages.push(await pageComposition(o.pdf, p, o.ops));
      } catch {
        /* page illisible : ignorée */
      }
    }
    const { findings, scanned } = compositionFindings(pages);
    parts.findings.push(...findings);
    note(t("Pages examinées (composition)"), String(pages.length));
    if (scanned.length) note(t("Pages numérisées"), scanned.join(", "));

    // Contrôles de contenu : texte du PDF, ou OCR pour les pages scannées sans texte.
    const toks: Tok[] = [];
    const noText: number[] = [];
    for (let p = 1; p <= total; p++) {
      o.onProgress?.(t("Lecture du texte : {p} / {n}", { p, n: total }));
      try {
        const page = await o.pdf.getPage(p);
        const content = await page.getTextContent();
        let count = 0;
        for (const it of content.items as { str?: string; transform?: number[]; width?: number; height?: number; fontName?: string }[]) {
          if (!it.str?.trim() || !it.transform) continue;
          const [a, b, c, d, e, f] = it.transform;
          if (Math.abs(b) > 0.01 * Math.abs(a) || a <= 0) continue; // texte tourné : ignoré
          toks.push({ text: it.str, x0: e, x1: e + (it.width ?? 0), base: f, h: Math.hypot(c, d) || it.height || 1, font: it.fontName, page: p });
          count++;
        }
        if (count < 5) noText.push(p);
      } catch {
        /* page illisible */
      }
    }
    const toOcr = noText.filter((p) => scanned.includes(p)).slice(0, o.maxOcrPages ?? 6);
    if (o.ocr && toOcr.length) {
      try {
        const words = await o.ocr(o.pdf, toOcr.map((p) => p - 1));
        for (const [index, list] of words) {
          for (const w of list) toks.push({ text: w.text, x0: w.start[0], x1: w.end[0], base: (w.start[1] + w.end[1]) / 2, h: w.height, page: index + 1, ocr: true });
        }
        note(t("Pages lues par OCR"), toOcr.join(", "));
      } catch {
        /* OCR indisponible : contrôles sur le texte du PDF seulement */
      }
    }
    parts.findings.push(...contentFindings(buildLines(toks)));
  }

  // 2. Images et pixels.
  let doc: PDFDocument | undefined;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    doc = undefined;
  }
  if (doc) {
    const imgs = pageImages(doc).slice(0, o.maxImages ?? 20);
    note(t("Images analysées"), String(imgs.length));

    // Qualités JPEG différentes sur une même page.
    const byPage = new Map<number, number[]>();
    for (const im of imgs) {
      const src = im.candidate.source;
      if ("jpeg" in src) {
        const q = jpegQuality(src.jpeg);
        if (q) byPage.set(im.page, [...(byPage.get(im.page) ?? []), q]);
      }
    }
    for (const [page, qs] of byPage) {
      if (qs.length > 1 && Math.max(...qs) - Math.min(...qs) >= 10) {
        parts.findings.push({
          severity: "notice",
          title: t("Images de qualités différentes sur une même page"),
          detail: t("Les images d'une même page ont été compressées avec des réglages différents : l'une d'elles peut provenir d'une autre source."),
          evidence: t("p. {n} : qualités JPEG {list}", { n: page, list: qs.join(", ") }),
        });
      }
    }

    // Taille affichée de chaque image (résolution, part de la page couverte).
    let shownSizes = new Map<PDFRef, { w: number; h: number }>();
    try {
      shownSizes = imageDisplaySizes(doc);
    } catch {
      /* contenu illisible : pas de résolution */
    }
    const screens: string[] = [];
    const screenPages = new Set<number>();

    // Pixels (navigateur seulement).
    const images: ImageAnalysis[] = [];
    for (const [k, im] of imgs.entries()) {
      const src = im.candidate.source;
      const quality = "jpeg" in src ? jpegQuality(src.jpeg) : undefined;
      if (!o.pixels) {
        images.push({ page: im.page, width: im.candidate.width, height: im.candidate.height, quality, ratio: 0, zones: [] });
        continue;
      }
      o.onProgress?.(t("Analyse des images : {p} / {n}", { p: k + 1, n: imgs.length }));
      let res;
      try {
        res = await o.pixels(im.candidate);
      } catch {
        res = undefined;
      }
      if (!res) continue;
      const { flags, zones, ratio } = flagBlocks(res.stats, { ela: "jpeg" in src });

      const W = im.candidate.width;
      const H = im.candidate.height;
      const zoneFr = zones.map((z) => ({
        x: (z.c0 * BLOCK) / W,
        y: (z.r0 * BLOCK) / H,
        w: Math.min(1, ((z.c1 - z.c0 + 1) * BLOCK) / W),
        h: Math.min(1, ((z.r1 - z.r0 + 1) * BLOCK) / H),
        kind: z.kind === "ela" ? t("recompression") : t("aplat lisse"),
      }));
      const heatmap = zones.length ? await res.heatmap(zones, flags) : undefined;
      const shown = shownSizes.get(im.ref);
      const dpi = shown && shown.w > 0 ? Math.round(W / (shown.w / 72)) : undefined;
      images.push({ page: im.page, width: W, height: H, quality, dpi, ratio, zones: zoneFr, heatmap });

      // Capture d'écran ou rendu numérique : seulement pour une image qui couvre la page.
      const size = doc.getPage(im.page - 1)?.getSize();
      if (shown && size && (shown.w * shown.h) / (size.width * size.height) >= 0.4) {
        const sc = screenSignals({ stats: res.stats, width: W, height: H, dpi });
        if (sc.likely) {
          screens.push(t("p. {n}, image {w} × {h} px : {list}", { n: im.page, w: W, h: H, list: sc.signals.join(" ; ") }));
          screenPages.add(im.page);
        }
      }
      if (zones.length) {
        const smooth = zones.some((z) => z.kind === "smooth");
        parts.findings.push({
          severity: "notice",
          title: smooth ? t("Aplat parfaitement lisse dans une image numérisée") : t("Zones de recompression anormale dans une image"),
          detail: smooth
            ? t("Une zone claire de l'image n'a aucun grain alors que le papier numérisé autour en a : typique d'un aplat ajouté numériquement (masquage).")
            : t("L'analyse du niveau d'erreur de recompression (ELA) fait ressortir des zones qui ne réagissent pas comme le reste de l'image : elles peuvent avoir été retouchées ou collées. Les contours très contrastés peuvent aussi en produire."),
          evidence: t("p. {n}, image {w} × {h} px{q} : {k} zone(s), {r} % de l'image ; {list}", {
            n: im.page,
            w: W,
            h: H,
            q: quality ? t(", qualité JPEG {q}", { q: quality }) : "",
            k: zones.length,
            r: (ratio * 100).toFixed(1),
            list: zoneFr
              .slice(0, 6)
              .map((z) => t("{kind} à {x} % / {y} % ({w} × {h} %)", { kind: z.kind, x: Math.round(z.x * 100), y: Math.round(z.y * 100), w: Math.round(z.w * 100), h: Math.round(z.h * 100) }))
              .join(" ; "),
          }),
        });
      }
    }
    parts.images = images;
    if (screens.length && screenPages.size < doc.getPageCount()) {
      // Quelques pages rendues dans un document par ailleurs vectoriel : annexes, cartes, schémas.
      parts.findings.push({
        severity: "info",
        title: t("Pages issues d'un rendu numérique"),
        detail: t("Certaines pages sont des images d'écran ou des rendus numériques (captures, cartes, schémas) au milieu d'un document par ailleurs numérique. Fréquent dans les rapports ; elles ne conservent pas de trace d'édition propre."),
        evidence: screens.slice(0, 12).join("  |  "),
      });
    } else if (screens.length) {
      parts.findings.push({
        severity: "notice",
        title: t("Page issue d'une capture d'écran ou d'un rendu numérique"),
        detail: t("La page est une image sans aucun grain de papier et présente des caractéristiques d'écran : ce n'est pas un scan. Une capture efface toutes les traces d'édition du fichier d'origine, et une retouche faite avant la capture n'est plus décelable. À vérifier si le document devrait être un original numérique (facture ou devis émis par un logiciel)."),
        evidence: screens.slice(0, 12).join("  |  "),
      });
    }
  }

  return finalizeReport(parts);
}
