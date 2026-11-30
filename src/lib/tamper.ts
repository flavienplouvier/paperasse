import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { t } from "../i18n";

/**
 * Analyse d'intégrité d'un PDF : détection méticuleuse des traces de
 * modification, destinée à un examen professionnel.
 *
 * Tous les contrôles sont structurels et se font sur l'appareil. Ils REPÈRENT
 * des indices d'édition et les documentent avec leur preuve brute ; ils ne
 * prouvent NI la fraude NI l'authenticité. Beaucoup d'indices sont parfaitement
 * normaux (un formulaire rempli, un fichier ré-enregistré en laisse aussi). Le
 * résultat est un faisceau d'indices à interpréter, pas un verdict.
 */

export type Severity = "warning" | "notice" | "info";

export interface Finding {
  severity: Severity;
  title: string;
  /** Ce que l'indice signifie, en clair. */
  detail: string;
  /** Valeur brute observée, pour l'examen fin. */
  evidence?: string;
}

export interface Detail {
  label: string;
  value: string;
}

export interface IntegrityReport {
  /** Indice de suspicion de modification (0–100), heuristique, pas une preuve. */
  score: number;
  /** Qualification de l'indice : aucune / faible / modérée / élevée. */
  level: string;
  signed: boolean;
  summary: string;
  findings: Finding[];
  /** Annexe technique : relevé exhaustif des valeurs observées. */
  details: Detail[];
  /** Analyse des images (scans), si elle a été faite. */
  images: ImageAnalysis[];
}

const WEIGHT: Record<Severity, number> = { warning: 45, notice: 22, info: 0 };
const ORDER: Record<Severity, number> = { warning: 0, notice: 1, info: 2 };

/** « D:20261130200628+01'00' » → Date, ou undefined. */
function parsePdfDate(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  const m = /D:(\d{4})(\d\d)(\d\d)(\d\d)?(\d\d)?(\d\d)?(?:([+\-Z])(\d\d)?'?(\d\d)?)?/.exec(s);
  if (!m) return undefined;
  const [, y, mo, d, h = "00", mi = "00", se = "00", sign, oh = "00", om = "00"] = m;
  let ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  if (sign && sign !== "Z") ms += (+oh * 60 + +om) * (sign === "-" ? 1 : -1) * 60000;
  return new Date(ms);
}

function fmtDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Toutes les occurrences d'un champ « /Clé (valeur) », dédoublonnées, dans l'ordre. */
function fields(raw: string, key: string): string[] {
  const re = new RegExp(`/${key}\\s*\\(((?:[^()\\\\]|\\\\.)*)\\)`, "g");
  const out: string[] = [];
  for (const m of raw.matchAll(re)) {
    const v = pdfText(m[1].replace(/\\([()\\])/g, "$1"));
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** Chaîne PDF lue en latin-1 : UTF-16BE si elle commence par la marque FE FF. */
function pdfText(s: string): string {
  if (!s.startsWith("\u00fe\u00ff")) return s;
  let out = "";
  for (let i = 2; i + 1 < s.length; i += 2) out += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1));
  return out;
}

/** Texte XMP (UTF-8) relu depuis la lecture latin-1 du fichier. */
function utf8(s: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff));
  } catch {
    return s;
  }
}

function xmp(raw: string, tag: string): string | undefined {
  const v = (new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(raw)?.[1] ?? new RegExp(`${tag}\\s*=\\s*"([^"]*)"`).exec(raw)?.[1])?.trim();
  return v ? utf8(v) : undefined;
}

/** Nom de logiciel comparable : sans symboles, accents ni casse. */
const softKey = (s: string) => s.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** Résultat partiel d'une analyse, à fusionner avant de produire le rapport. */
export interface AnalysisParts {
  findings: Finding[];
  details: Detail[];
  signed: boolean;
  images?: ImageAnalysis[];
}

/** Analyse d'une image (scan) : qualité, zones anormales, carte de chaleur. */
export interface ImageAnalysis {
  page: number;
  width: number;
  height: number;
  /** Qualité JPEG estimée (tables de quantification), si l'image est en JPEG. */
  quality?: number;
  /** Résolution d'affichage dans la page (points par pouce). */
  dpi?: number;
  /** Part de l'image couverte par des zones anormales (0–1). */
  ratio: number;
  /** Zones anormales, en fractions de l'image (0–1, origine en haut à gauche). */
  zones: { x: number; y: number; w: number; h: number; kind: string }[];
  /** Image PNG : l'image en gris avec les zones anormales en rouge. */
  heatmap?: Uint8Array;
}

export async function analyzeIntegrity(bytes: Uint8Array): Promise<IntegrityReport> {
  return finalizeReport(await structuralAnalysis(bytes));
}

/** Contrôles structurels du fichier (révisions, dates, métadonnées, signatures…). */
export async function structuralAnalysis(bytes: Uint8Array): Promise<AnalysisParts> {
  const raw = new TextDecoder("latin1").decode(bytes);
  const findings: Finding[] = [];
  const details: Detail[] = [];
  const add = (severity: Severity, title: string, detail: string, evidence?: string) => findings.push({ severity, title, detail, evidence });
  const note = (label: string, value: string | undefined) => value && details.push({ label, value });

  const version = /^%PDF-(\d+\.\d+)/.exec(raw)?.[1];
  note(t("Version PDF"), version);
  note(t("Taille du fichier"), `${bytes.length.toLocaleString("fr-FR")} ${t("octets")}`);

  // 1. Révisions successives (enregistrement incrémental).
  const eofOffsets: number[] = [];
  for (const m of raw.matchAll(/%%EOF/g)) eofOffsets.push(m.index!);
  const revisions = eofOffsets.length;
  const hasPrev = /\/Prev\s+\d+/.test(raw);
  note(t("Révisions (marqueurs %%EOF)"), String(revisions));
  if (revisions > 1 || hasPrev) {
    add(
      "notice",
      t("Enregistré par ajouts successifs"),
      t("Le fichier a été modifié après sa première version. Les versions antérieures peuvent subsister dans le fichier et rester récupérables."),
      t("{n} révisions, octets {list}{prev}", { n: Math.max(revisions, 2), list: eofOffsets.join(", "), prev: hasPrev ? t(" ; chaîne /Prev présente") : "" }),
    );
  }

  // 2. Dates de création / modification.
  const created = fields(raw, "CreationDate");
  const modified = fields(raw, "ModDate");
  note(t("Dates de création (/CreationDate)"), created.join("  |  "));
  note(t("Dates de modification (/ModDate)"), modified.join("  |  "));
  const c0 = parsePdfDate(created[0]);
  const m0 = parsePdfDate(modified[modified.length - 1]);
  if (c0 && m0 && m0.getTime() - c0.getTime() > 60_000) {
    add("notice", t("Modifié après sa création"), t("La date de modification est postérieure à la date de création."), t("Création {a} → modification {b} (écart {d})", { a: fmtDate(c0), b: fmtDate(m0), d: humanGap(m0.getTime() - c0.getTime()) }));
  } else if (c0 && m0) {
    add("info", t("Dates cohérentes"), t("Création et dernière modification coïncident."), fmtDate(c0));
  }
  if (modified.length > 1) {
    add("notice", t("Plusieurs dates de modification"), t("Le fichier porte plusieurs dates de modification, trace d'enregistrements multiples."), modified.join("  |  "));
  }

  // 3. Identifiant du fichier (/ID) : original vs version courante.
  const ids = [...raw.matchAll(/\/ID\s*\[\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)];
  const id = ids[ids.length - 1];
  if (id) {
    note(t("Identifiant d'origine (/ID[0])"), id[1]);
    note(t("Identifiant de version (/ID[1])"), id[2]);
    if (id[1].toLowerCase() !== id[2].toLowerCase()) {
      add("notice", t("Identifiant de version modifié"), t("L'identifiant courant diffère de l'identifiant d'origine : le document a changé depuis sa création."), `${id[1]} ≠ ${id[2]}`);
    } else {
      add("info", t("Identifiant d'origine conservé"), t("L'identifiant de version est identique à celui d'origine."), id[1]);
    }
  }

  // 4. Métadonnées XMP : historique et sessions.
  // Historique XMP : chaque événement (rdf:li) est lu en entier, pour garder action, date et logiciel alignés.
  const evField = (item: string, k: string) => (new RegExp(`<stEvt:${k}>\\s*([^<]*?)\\s*<`).exec(item)?.[1] ?? new RegExp(`stEvt:${k}\\s*=\\s*"([^"]*)"`).exec(item)?.[1])?.trim();
  const raw_lines: string[] = [];
  for (const hist of raw.matchAll(/<xmpMM:History>([\s\S]*?)<\/xmpMM:History>/g)) {
    for (const li of hist[1].matchAll(/<rdf:li\b([\s\S]*?)(?:\/>|<\/rdf:li>)/g)) {
      const action = evField(li[1], "action");
      if (!action) continue;
      const when = evField(li[1], "when");
      const soft = evField(li[1], "softwareAgent");
      raw_lines.push(`${action}${when ? " @ " + when : ""}${soft ? " (" + soft + ")" : ""}`);
    }
  }
  if (/xmpMM:History/.test(raw)) {
    // Dédoublonnage des lignes identiques consécutives avec leur nombre.
    const lines: string[] = [];
    for (const l of raw_lines) {
      const m = /^(.*) \(×(\d+)\)$/.exec(lines[lines.length - 1] ?? "");
      const prev = m ? m[1] : lines[lines.length - 1];
      if (prev === l) lines[lines.length - 1] = `${l} (×${(m ? +m[2] : 1) + 1})`;
      else lines.push(l);
    }
    add("notice", t("Historique de modifications dans les métadonnées"), t("Les métadonnées XMP conservent une trace des éditions successives."), lines.join("  |  ") || t("historique présent"));
    if (lines.length) note(t("Événements XMP (xmpMM:History)"), lines.join("  |  "));
  }
  if (/xmpMM:DerivedFrom/.test(raw)) {
    add("notice", t("Dérivé d'un autre document"), t("Les métadonnées indiquent que ce fichier dérive d'un document antérieur (xmpMM:DerivedFrom)."), xmp(raw, "stRef:documentID") ?? t("référence présente"));
  }
  const instances = new Set([...raw.matchAll(/xmpMM:InstanceID[>"=]\s*([^"<\s]+)/g)].map((m) => m[1].replace(/^["']/, "")));
  if (instances.size > 1) {
    add("notice", t("Plusieurs identifiants de session"), t("Le fichier porte plusieurs identifiants d'instance, signe de ré-enregistrements successifs."), [...instances].join("  |  "));
  }

  // 5. Logiciels déclarés (dictionnaire Info et XMP).
  const prodInfo = fields(raw, "Producer")[0];
  const creaInfo = fields(raw, "Creator")[0];
  const prodXmp = xmp(raw, "pdf:Producer");
  const creaXmp = xmp(raw, "xmp:CreatorTool");
  note(t("Producteur (Info)"), prodInfo);
  note(t("Créateur (Info)"), creaInfo);
  note(t("Producteur (XMP)"), prodXmp);
  note(t("Outil créateur (XMP)"), creaXmp);
  if (prodInfo || creaInfo || prodXmp) {
    add("info", t("Logiciels déclarés"), [creaInfo && t("créé avec {c}", { c: creaInfo }), prodInfo && t("produit par {p}", { p: prodInfo })].filter(Boolean).join(" · "), [prodXmp && `XMP: ${prodXmp}`, creaXmp && `XMP: ${creaXmp}`].filter(Boolean).join("  |  ") || undefined);
  }
  // Désaccord réel (pas seulement d'encodage) entre les deux déclarations.
  if (prodInfo && prodXmp) {
    const a = softKey(prodInfo);
    const b = softKey(prodXmp);
    if (a && b && !a.includes(b) && !b.includes(a))
      add("notice", t("Producteur incohérent entre Info et XMP"), t("Le logiciel producteur déclaré dans le dictionnaire Info ne correspond pas à celui des métadonnées XMP : le fichier a été réécrit par un autre logiciel que celui qui l'a produit."), `Info: ${prodInfo}  ≠  XMP: ${prodXmp}`);
  }
  // Modification déclarée par une bibliothèque PDF (« modified using iText … »).
  const rewrittenBy = [prodInfo, prodXmp].find((p) => p && /modified using|modifi[ée] (avec|par)/i.test(p));
  if (rewrittenBy) add("info", t("Fichier modifié par un second logiciel"), t("Le producteur indique que le fichier a été modifié après sa création par une bibliothèque PDF. Fréquent pour une signature électronique ou un tampon ajouté par une plateforme ; à rapprocher des autres indices."), rewrittenBy);

  // 6. Marqueur d'édition de texte d'Acrobat (très spécifique).
  if (/\/TouchUp_TextEdit/.test(raw)) {
    add("warning", t("Texte retouché avec Acrobat"), t("Le document contient le marqueur /TouchUp_TextEdit, laissé par l'édition directe de texte dans Adobe Acrobat."), "/TouchUp_TextEdit");
  }

  // 7. Signature électronique.
  const subFilter = /\/SubFilter\s*\/([A-Za-z0-9.]+)/.exec(raw)?.[1];
  if (/\/ByteRange\s*\[/.test(raw) || /\/Type\s*\/Sig\b/.test(raw) || subFilter) {
    add("warning", t("Document signé électroniquement"), t("Ce PDF porte une signature électronique. Toute modification, même d'un seul octet, l'invalide définitivement. Vérifiez la signature dans un outil dédié."), subFilter ? `/SubFilter /${subFilter}` : "/ByteRange");
    note(t("Type de signature (/SubFilter)"), subFilter);
  }

  // 8. JavaScript embarqué.
  if (/\/JavaScript\b/.test(raw) || /\/JS\s*[(<]/.test(raw)) {
    add("notice", t("JavaScript embarqué"), t("Le document contient du code JavaScript. Souvent anodin (calculs de formulaire), parfois utilisé à des fins trompeuses."), "/JavaScript");
  }

  // 9. Texte ajouté dans une sous-police différente.
  const prefixes = new Map<string, Set<string>>();
  for (const m of raw.matchAll(/\/BaseFont\s*\/([A-Z]{6})\+([A-Za-z0-9._-]+)/g)) {
    const set = prefixes.get(m[2]) ?? new Set<string>();
    set.add(m[1]);
    prefixes.set(m[2], set);
  }
  const multi = [...prefixes].filter(([, set]) => set.size > 1);
  if (multi.length) {
    add("notice", t("Texte ajouté dans une police existante"), t("Une même police apparaît en plusieurs sous-ensembles, ce qui se produit quand du texte est ajouté après la création initiale."), multi.map(([font, set]) => `${font} (${[...set].join(", ")})`).join("  |  "));
  }

  // 10. Objets remplacés (génération > 0) — nécessite d'ouvrir le document.
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    const gens = new Map<number, number>();
    for (const [ref] of doc.context.enumerateIndirectObjects()) gens.set(ref.objectNumber, Math.max(gens.get(ref.objectNumber) ?? 0, ref.generationNumber));
    const replaced = [...gens].filter(([, g]) => g > 0).map(([n]) => n);
    note(t("Objets indirects"), String(gens.size));
    if (replaced.length) {
      add("notice", t("Objets remplacés"), t("Des objets du document ont une version plus récente qui a supplanté l'originale — typique d'une modification incrémentale."), t("{n} objet(s) : n° {list}", { n: replaced.length, list: replaced.slice(0, 30).join(", ") + (replaced.length > 30 ? "…" : "") }));
    }
    const widgets = (raw.match(/\/Subtype\s*\/Widget/g) ?? []).length;
    if (widgets) add("info", t("Champs de formulaire"), t("Le document contient des champs de formulaire remplissables."), t("{n} champ(s)", { n: widgets }));
  } catch {
    add("info", t("Contenu non analysable en détail"), t("Le document est chiffré ou protégé : seule la structure visible a pu être examinée."), undefined);
  }

  const signed = findings.some((f) => f.title === t("Document signé électroniquement"));
  return { findings, details, signed };
}

/** Assemble le rapport final : indice de suspicion, niveau et synthèse. */
export function finalizeReport(parts: AnalysisParts): IntegrityReport {
  const findings = [...parts.findings];
  const score = Math.min(100, findings.reduce((s, f) => s + WEIGHT[f.severity], 0));
  const level = score === 0 ? t("aucune") : score < 25 ? t("faible") : score < 55 ? t("modérée") : t("élevée");
  findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const edited = findings.some((f) => f.severity !== "info");
  const summary = edited
    ? t("Des indices de modification ont été relevés (indice de suspicion {s} %). Ce sont des pistes à examiner, pas une preuve : un formulaire rempli ou un simple ré-enregistrement en produit aussi.", { s: score })
    : t("Aucun indice de modification relevé par les contrôles structurels. Cela ne prouve pas l'authenticité du document.");
  return { score, level, signed: parts.signed, summary, findings, details: parts.details, images: parts.images ?? [] };
}

function humanGap(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return t("{n} j", { n: days });
  const h = Math.floor(ms / 3_600_000);
  if (h >= 1) return t("{n} h", { n: h });
  return t("{n} min", { n: Math.max(1, Math.floor(ms / 60_000)) });
}

// --------------------------------------------------------------- compte rendu PDF

const SEV_LABEL: Record<Severity, string> = { warning: "ALERTE", notice: "INDICE", info: "INFO" };
const SEV_RGB: Record<Severity, [number, number, number]> = { warning: [0.78, 0.15, 0.1], notice: [0.82, 0.5, 0.05], info: [0.3, 0.35, 0.42] };

/** Compte rendu PDF détaillé, prêt à être téléchargé et archivé. */
export async function buildIntegrityReportPdf(fileName: string, report: IntegrityReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(t("Compte rendu d'analyse d'intégrité"));
  doc.setProducer("Paperasse PDF");
  doc.setCreationDate(new Date());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Helvetica (WinAnsi) n'encode pas certains caractères : on les remplace.
  const safe = (s: string) =>
    s
      .replace(/→/g, "->")
      .replace(/≠/g, "!=")
      .replace(/≥/g, ">=")
      .replace(/≤/g, "<=")
      .replace(/…/g, "...")
      .replace(/[—–]/g, "-")
      .replace(/[“”«»]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[    ]/g, " ")
      .replace(/[×✗]/g, "x")
      .replace(/[•▪]/g, "-")
      .replace(/\t/g, "  ")
      .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");

  const M = 56;
  const W = 595.28;
  const top = 841.89 - M;
  let page = doc.addPage([W, 841.89]);
  let y = top;

  const space = (h: number) => {
    if (y - h < M) {
      page = doc.addPage([W, 841.89]);
      y = top;
    }
  };
  const wrap = (text: string, f: PDFFont, size: number, maxW: number): string[] => {
    const lines: string[] = [];
    for (const para of safe(text).split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/)) {
        const tryLine = line ? line + " " + word : word;
        if (f.widthOfTextAtSize(tryLine, size) > maxW && line) {
          lines.push(line);
          line = word;
        } else line = tryLine;
      }
      lines.push(line);
    }
    return lines;
  };
  const write = (text: string, f: PDFFont, size: number, color: [number, number, number] = [0.1, 0.12, 0.15], indent = 0, gap = 3) => {
    for (const line of wrap(text, f, size, W - 2 * M - indent)) {
      space(size + gap);
      page.drawText(line, { x: M + indent, y: y - size, size, font: f, color: rgb(...color) });
      y -= size + gap;
    }
  };
  const rule = () => {
    space(14);
    page.drawLine({ start: { x: M, y: y - 6 }, end: { x: W - M, y: y - 6 }, thickness: 0.6, color: rgb(0.8, 0.82, 0.85) });
    y -= 14;
  };

  // En-tête.
  write(t("Compte rendu d'analyse d'intégrité"), bold, 18);
  y -= 2;
  write(t("Généré le {d} par Paperasse — analyse locale, aucun fichier n'a été transmis.", { d: fmtDate(new Date()) }), font, 9, [0.4, 0.44, 0.5]);
  write(t("Fichier analysé : {f}", { f: fileName }), font, 10, [0.3, 0.33, 0.4]);
  rule();

  // Indice de suspicion.
  const [r, g, b] = SEV_RGB[report.score >= 55 ? "warning" : report.score >= 25 ? "notice" : "info"];
  space(30);
  page.drawText(safe(t("Indice de suspicion de modification : {s} %", { s: report.score })), { x: M, y: y - 20, size: 15, font: bold, color: rgb(r, g, b) });
  y -= 30;
  write(t("Suspicion {level}. Cet indice est une heuristique fondée sur les indices ci-dessous ; ce n'est pas une preuve de falsification.", { level: report.level }), font, 9, [0.4, 0.44, 0.5]);
  y -= 4;
  write(report.summary, font, 10);
  rule();

  // Observations.
  write(t("Observations ({n})", { n: report.findings.length }), bold, 13);
  y -= 4;
  for (const f of report.findings) {
    space(16);
    const tag = `[${t(SEV_LABEL[f.severity])}] `;
    page.drawText(safe(tag), { x: M, y: y - 11, size: 10, font: bold, color: rgb(...SEV_RGB[f.severity]) });
    const indent = bold.widthOfTextAtSize(tag, 10);
    for (const [i, line] of wrap(f.title, bold, 11, W - 2 * M - indent).entries()) {
      if (i > 0) space(13);
      page.drawText(safe(line), { x: M + indent, y: y - 11, size: 11, font: bold, color: rgb(0.1, 0.12, 0.15) });
      y -= 13;
    }
    write(f.detail, font, 9.5, [0.2, 0.23, 0.28], 10, 2.5);
    if (f.evidence) write(t("Preuve : {e}", { e: f.evidence }), font, 8.5, [0.45, 0.3, 0.3], 10, 2.5);
    y -= 6;
  }
  rule();

  // Analyse des images (scans).
  const shown = report.images.filter((im) => im.zones.length || im.quality);
  if (shown.length) {
    write(t("Analyse des images ({n})", { n: report.images.length }), bold, 13);
    y -= 2;
    write(t("Rouge : recompression anormale (ELA). Orange : aplat parfaitement lisse sur un papier numérisé grainé. Positions en % de l'image, depuis le coin haut gauche."), font, 8.5, [0.45, 0.48, 0.54]);
    y -= 4;
    for (const im of shown) {
      write(
        t("Page {p} — image {w} × {h} px{q} : {k} zone(s) anormale(s), {r} % de l'image", {
          p: im.page,
          w: im.width,
          h: im.height,
          q: (im.quality ? t(", qualité JPEG {q}", { q: im.quality }) : "") + (im.dpi ? t(", {dpi} ppp", { dpi: im.dpi }) : ""),
          k: im.zones.length,
          r: (im.ratio * 100).toFixed(1),
        }),
        bold,
        10,
      );
      for (const z of im.zones.slice(0, 10)) {
        write(
          t("{kind} à {x} % / {y} % ({w} × {h} %)", { kind: z.kind, x: Math.round(z.x * 100), y: Math.round(z.y * 100), w: Math.round(z.w * 100), h: Math.round(z.h * 100) }),
          font,
          9,
          [0.2, 0.23, 0.28],
          10,
          2,
        );
      }
      if (im.heatmap) {
        try {
          const png = await doc.embedPng(im.heatmap);
          const maxW = W - 2 * M;
          const s = Math.min(maxW / png.width, 330 / png.height, 1.2);
          const w = png.width * s;
          const h = png.height * s;
          space(h + 10);
          page.drawImage(png, { x: M, y: y - h - 4, width: w, height: h });
          y -= h + 10;
        } catch {
          /* carte de chaleur illisible : ignorée */
        }
      }
      y -= 6;
    }
    rule();
  }

  // Annexe technique.
  write(t("Détails techniques"), bold, 13);
  y -= 4;
  for (const d of report.details) {
    write(`${d.label}`, bold, 9, [0.25, 0.28, 0.34], 0, 1.5);
    write(d.value, font, 9, [0.2, 0.23, 0.28], 10, 3);
  }
  rule();

  write(
    t("Méthode : examen de la structure du PDF (révisions, objets, dates, identifiants, métadonnées XMP, signatures, polices), de la composition des pages (texte masqué, caches blancs, images incrustées, texte ajouté sur un scan) et des images (qualité JPEG, niveau d'erreur de recompression, aplats lisses). Limites : ces contrôles repèrent des traces d'édition ; leur absence ne garantit pas l'authenticité, leur présence n'est pas une preuve de fraude. Un document signé électroniquement doit être vérifié avec un outil de validation de signature."),
    font,
    8.5,
    [0.45, 0.48, 0.54],
  );

  return doc.save();
}
