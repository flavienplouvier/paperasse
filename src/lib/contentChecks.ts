import { t } from "../i18n";
import type { Finding } from "./tamper";

/**
 * Contrôles du CONTENU d'un document (factures, devis, attestations) : ils
 * portent sur ce qui est écrit, pas sur le fichier, et restent donc valables
 * sur un scan, une capture ou un document réimprimé.
 *
 * - calculs : quantité × prix = montant de ligne, somme des lignes = total HT,
 *   HT + TVA = TTC, base × taux = TVA ;
 * - taux de TVA périmés (19,6 % et 7 %, remplacés au 1er janvier 2014) ;
 * - identifiants : clé de contrôle du SIREN/SIRET, de l'IBAN, du n° de TVA
 *   intracommunautaire et cohérence avec le SIRET voisin ;
 * - dates impossibles ;
 * - typographie : montant écrit dans une police isolée, montant d'une autre
 *   taille ou décalé par rapport aux autres montants de sa ligne.
 *
 * Chaque contrôle ne conclut que lorsque la structure est sans ambiguïté
 * (tableau dont d'autres lignes se vérifient, une seule combinaison de
 * totaux…). Le texte lu par OCR peut contenir des erreurs de lecture : les
 * indices qui en dépendent le disent et ne sont jamais des alertes.
 */

export interface Tok {
  text: string;
  x0: number;
  x1: number;
  /** Ligne de base (y PDF). */
  base: number;
  /** Hauteur du texte (taille de police ou hauteur du mot). */
  h: number;
  font?: string;
  page: number;
  ocr?: boolean;
}

export interface Line {
  page: number;
  text: string;
  base: number;
  h: number;
  x0: number;
  toks: Tok[];
  ocr: boolean;
}

function median(v: number[]): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** Regroupe les fragments en lignes ; un grand écart devient une tabulation (changement de colonne). */
export function buildLines(toks: Tok[]): Line[] {
  const byPage = new Map<number, Tok[]>();
  for (const tk of toks) if (tk.text.trim()) byPage.set(tk.page, [...(byPage.get(tk.page) ?? []), tk]);
  const lines: Line[] = [];
  for (const [page, list] of byPage) {
    const sorted = [...list].sort((a, b) => b.base - a.base || a.x0 - b.x0);
    const groups: Tok[][] = [];
    for (const tk of sorted) {
      const g = groups.find((gr) => Math.abs(gr[0].base - tk.base) <= Math.max(1.5, 0.35 * Math.min(gr[0].h, tk.h)));
      if (g) g.push(tk);
      else groups.push([tk]);
    }
    for (const g of groups) {
      g.sort((a, b) => a.x0 - b.x0);
      const h = median(g.map((x) => x.h));
      let text = "";
      let prev: Tok | undefined;
      for (const tk of g) {
        if (prev) {
          const gap = tk.x0 - prev.x1;
          text += gap > 1.2 * h ? "\t" : gap > 0.12 * h || /\s$/.test(prev.text) ? " " : "";
        }
        text += tk.text.replace(/\s+$/, "");
        prev = tk;
      }
      lines.push({ page, text, base: median(g.map((x) => x.base)), h, x0: g[0].x0, toks: g, ocr: g.some((x) => x.ocr) });
    }
  }
  return lines.sort((a, b) => a.page - b.page || b.base - a.base);
}

// --------------------------------------------------------------- nombres

export interface Num {
  value: number;
  decimals: number;
  raw: string;
  /** Position dans le texte de la ligne. */
  at: number;
  percent: boolean;
  negative: boolean;
}

/**
 * Montants au format français ou anglais : « 2 160,00 », « 12 987,56 »,
 * « 110,000 », « 1.234,56 », « 1,234.56 », « 19,60 % ». Les groupes de
 * milliers ne sont joints qu'à travers une espace simple (pas une tabulation).
 * Les chiffres collés à une lettre (« B7 », « FR16 ») ne sont pas des montants.
 */
export function parseNumbers(text: string): Num[] {
  const out: Num[] = [];
  const re =
    /(?<![\p{L}\d.,])\d{1,3}(?:(?:[   ]|\.(?=\d{3}(?!\d))|,(?=\d{3}(?:,\d{3})*\.\d))\d{3})*(?:[.,]\d+)?(?![\d\p{L}])|(?<![\p{L}\d.,])\d+(?:[.,]\d+)?(?![\d\p{L}])/gu;
  for (const m of text.matchAll(re)) {
    const raw = m[0].trim();
    const i = m.index!;
    const before = text[i - 1];
    const after = text[i + m[0].length];
    // Date ou heure (« 10/11/2026 », « 12:30 ») : ignorée.
    if (before === "/" || after === "/" || after === ":" || before === ":" || (before === "-" && /\d/.test(text[i - 2] ?? ""))) continue;
    let intPart = raw;
    let dec = "";
    const lastSep = Math.max(raw.lastIndexOf(","), raw.lastIndexOf("."));
    if (lastSep >= 0) {
      const tail = raw.slice(lastSep + 1);
      // Le dernier séparateur est décimal, sauf un point qui ne fait que grouper des milliers (« 1.234.567 »).
      if (raw[lastSep] === "," || !(tail.length === 3 && raw.split(".").length > 2)) {
        intPart = raw.slice(0, lastSep);
        dec = tail;
      }
    }
    const value = Number(intPart.replace(/[   .,]/g, "") + (dec ? "." + dec : ""));
    if (!Number.isFinite(value)) continue;
    const percent = /^\s*%/.test(text.slice(i + m[0].length));
    const negative = /[-−]\s?$/.test(text.slice(Math.max(0, i - 2), i)) && !/\d/.test(text[i - 3] ?? "");
    out.push({ value, decimals: dec.length, raw, at: i, percent, negative });
  }
  return out;
}

/** Fragment qui n'est qu'un montant : « 2 160,00 », « 1 062,00 € », « 500 € ». */
const AMOUNT = /^\s*[-−]?\s?(?:\d{1,3}(?:[   .]\d{3})*,\d{2}|\d+,\d{2}|\d+(?:[.,]\d{2})?\s*€)\s*(?:€|EUR|HT|TTC)?\s*$/i;

const fmt = (v: number) => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[  ]/g, " ");
const close = (a: number, b: number, rel = 0.005) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * rel);

// --------------------------------------------------------------- identifiants

export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** SIRET : clé de Luhn ; les établissements de La Poste (SIREN 356 000 000) peuvent aussi avoir une somme de chiffres multiple de 5. */
export function siretValid(siret: string): boolean {
  if (!/^\d{14}$/.test(siret)) return false;
  if (luhn(siret)) return true;
  return siret.startsWith("356000000") && [...siret].reduce((s, c) => s + +c, 0) % 5 === 0;
}
export const sirenValid = (siren: string) => /^\d{9}$/.test(siren) && luhn(siren);

/** Clé du n° de TVA intracommunautaire français : (12 + 3 × (SIREN mod 97)) mod 97. */
export function tvaKey(siren: string): string {
  return String((12 + 3 * (Number(siren) % 97)) % 97).padStart(2, "0");
}

export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const c of moved) {
    const v = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const d of v) rest = (rest * 10 + +d) % 97;
  }
  return rest === 1;
}

// --------------------------------------------------------------- contrôles

const RATES = [20, 10, 5.5, 2.1, 8.5, 0.9, 1.05, 13, 19.6, 7];

/** Pays qui utilisent l'IBAN (les DROM-COM utilisent le préfixe FR). */
const IBAN_COUNTRIES = new Set("AD AE AT BA BE BG BH BR CH CR CY CZ DE DK DO EE EG ES FI FO FR GB GE GI GL GR GT HR HU IE IL IQ IS IT JO KW KZ LB LC LI LT LU LV MA MC MD ME MK MR MT MU NL NO PK PL PS PT QA RO RS SA SC SE SI SK SM ST SV TL TN TR UA VA VG XK".split(" "));

type Push = (key: string, severity: "warning" | "notice" | "info", title: string, detail: string, item: string) => void;

const where = (l: Line) => t("p. {n} : {text}", { n: l.page, text: `« ${l.text.replace(/\t/g, "  ").replace(/\s+/g, " ").trim().slice(0, 110)} »` });
const ocrNote = (l: Line) => (l.ocr ? t(" (lu par OCR : vérifier la lecture)") : "");
const hasVatWord = (s: string) => /\bt\.?\s?v\.?\s?a\b|\bvat\b/i.test(s) && !/intra|n°\s*t\.?v\.?a|num[ée]ro/i.test(s);

/** Montants positifs d'une ligne (hors pourcentages). */
const amounts = (l: Line) => parseNumbers(l.text).filter((n) => !n.percent && !n.negative);
/** Dernier montant à deux décimales de la ligne. */
const lastAmount = (l: Line) => amounts(l).filter((n) => n.decimals === 2).pop()?.value;

/** Ligne de détail cohérente : un produit de deux nombres de la ligne donne son dernier montant. */
function rowProduct(l: Line): { ok: boolean; total?: number } {
  const ns = amounts(l);
  if (ns.length < 3) return { ok: false };
  const last = ns[ns.length - 1];
  if (last.decimals !== 2) return { ok: false };
  const head = ns.slice(0, -1);
  for (let i = 0; i < head.length; i++)
    for (let j = i + 1; j < head.length; j++) {
      const prod = head[i].value * head[j].value;
      // Quantité × prix, ou base × taux en % (cotisations d'un bulletin de paie).
      if (close(prod, last.value) || close(prod / 100, last.value)) return { ok: true, total: last.value };
    }
  return { ok: false };
}

function amountsCheck(lines: Line[], push: Push) {
  const allText = lines.map((l) => l.text).join("\n");
  const pages = [...new Set(lines.map((l) => l.page))];
  const rowsByPage = new Map<number, number[]>();
  const consistentLines = new Set<Line>();

  // 1. Lignes de détail : quantité × prix unitaire = montant.
  const pending: { l: Line; q: { raw: string; value: number }; p: { raw: string; value: number }; last: { raw: string; value: number } }[] = [];
  for (const l of lines) {
    if (!/\p{L}{3}/u.test(l.text) || /remise|escompte|acompte|\btota(l|ux)\b|\bnet\b|t\.?t\.?c/i.test(l.text) || hasVatWord(l.text)) continue;
    const r = rowProduct(l);
    if (r.ok) {
      consistentLines.add(l);
      rowsByPage.set(l.page, [...(rowsByPage.get(l.page) ?? []), r.total!]);
      continue;
    }
    const ns = amounts(l);
    if (ns.length !== 3) continue;
    const [q, p, last] = ns;
    // Paire HT / TTC sur une même ligne (« 226,80 €  272,16 € ») : pas une ligne quantité × prix.
    if (RATES.some((r) => close(p.value * (1 + r / 100), last.value))) continue;
    // Forme « quantité  prix unitaire  montant » : prix décimal, quantité ≥ 1, montant ≥ prix.
    if (last.decimals === 2 && p.decimals >= 2 && q.value >= 1 && last.value >= p.value - 0.01 && Math.abs(q.value * p.value - last.value) > Math.max(0.05, last.value * 0.01))
      pending.push({ l, q, p, last });
  }
  // On ne conclut que dans un tableau dont d'autres lignes se vérifient.
  for (const { l, q, p, last } of pending) {
    if (!(rowsByPage.get(l.page)?.length ?? 0)) continue;
    push(
      "row",
      l.ocr ? "notice" : "warning",
      t("Ligne de détail incohérente"),
      t("Le montant d'une ligne ne correspond pas à la quantité multipliée par le prix unitaire, alors que les autres lignes du tableau se vérifient."),
      t("{w} : {q} × {p} = {calc}, et non {shown}{o}", { w: where(l), q: q.raw, p: p.raw, calc: fmt(q.value * p.value), shown: last.raw, o: ocrNote(l) }),
    );
  }

  // 2. Totaux, page par page : une combinaison HT + TVA = TTC doit exister parmi les étiquettes trouvées.
  for (const page of pages) {
    const pl = lines.filter((l) => l.page === page);
    const pick = (test: (s: string) => boolean) =>
      pl.filter((l) => test(l.text)).flatMap((l) => {
        const v = lastAmount(l);
        return v !== undefined ? [{ l, v }] : [];
      });
    const ht = pick((s) => /\b(total|montant|net|sous-total)\s*(g[ée]n[ée]ral\s*)?h\.?\s?t\.?\b/i.test(s) && !/t\.?t\.?c/i.test(s));
    const tva = pick((s) => hasVatWord(s) && /total|dont|montant|^\s*t\.?v\.?a/i.test(s) && !/\bh\.?t\.?\b|t\.?t\.?c|taux/i.test(s));
    const ttc = pick((s) => /(total|net|montant).{0,12}t\.?\s?t\.?\s?c\.?\b|net\s*[àa]\s*payer/i.test(s));
    if (!ht.length || !tva.length || !ttc.length) continue;
    const discount = pl.some((l) => /remise|escompte|rabais|acompte/i.test(l.text) && parseNumbers(l.text).some((n) => n.negative));
    const ok = discount || ht.some((h) => tva.some((v) => ttc.some((c) => close(h.v + v.v, c.v, 0))));
    if (!ok && ht.length === 1 && tva.length === 1 && new Set(ttc.map((c) => c.v)).size === 1) {
      const ocr = ht[0].l.ocr || tva[0].l.ocr || ttc[0].l.ocr;
      push(
        "totals",
        ocr ? "notice" : "warning",
        t("Totaux incohérents"),
        t("Le total TTC n'est pas égal au total HT augmenté de la TVA."),
        t("p. {n} : HT {ht} + TVA {tva} = {calc}, mais TTC affiché {ttc}{o}", { n: page, ht: fmt(ht[0].v), tva: fmt(tva[0].v), calc: fmt(ht[0].v + tva[0].v), ttc: fmt(ttc[0].v), o: ocr ? t(" (lu par OCR : vérifier la lecture)") : "" }),
      );
    }
    // Somme des lignes : elle ne peut pas dépasser le total HT (ni le TTC, si les lignes sont TTC).
    const rows = pages.filter((p) => p <= page).flatMap((p) => rowsByPage.get(p) ?? []);
    if (ht.length === 1 && rows.length >= 2 && !/remise|escompte|option|variante|acompte/i.test(allText)) {
      const sum = rows.reduce((a, v) => a + v, 0);
      if (sum > ht[0].v * 1.001 + 0.01 && !ttc.some((c) => close(sum, c.v, 0.001)))
        push(
          "sum",
          ht[0].l.ocr ? "notice" : "warning",
          t("La somme des lignes dépasse le total HT"),
          t("L'addition des montants des lignes de détail est supérieure au total HT affiché."),
          t("p. {n} : {k} lignes, somme {sum}, total HT affiché {ht}", { n: page, k: rows.length, sum: fmt(sum), ht: fmt(ht[0].v) }),
        );
    }
    // Plusieurs totaux généraux différents, sans acompte ni remise.
    const totals = ttc.filter((c) => /total|net\s*[àa]\s*payer/i.test(c.l.text) && !/sous-total/i.test(c.l.text));
    if (new Set(totals.map((c) => c.v)).size > 1 && !/acompte|d[ée]j[àa] (pay|r[ée]gl)|remise|escompte|report|solde|option|variante/i.test(allText))
      push("ttc2", "notice", t("Plusieurs totaux TTC différents"), t("Le document affiche des totaux TTC ou nets à payer différents, sans acompte ni remise mentionnés."), totals.map((c) => where(c.l)).join(" ; "));
  }

  // 3. Taux de TVA : périmés, et base × taux = montant de TVA sur les lignes du récapitulatif de TVA.
  for (const l of lines) {
    const header = lines.some((o) => o.page === l.page && /taux\s*(de\s*)?t\.?v\.?a|t\.?v\.?a\s*%/i.test(o.text) && o.base > l.base && o.base - l.base < 4 * l.h);
    if (!(hasVatWord(l.text) || header) || /remise|escompte/i.test(l.text) || consistentLines.has(l)) continue;
    const ns = parseNumbers(l.text);
    const rates = ns.filter((n) => (n.percent || n.decimals >= 1 || hasVatWord(l.text)) && RATES.includes(n.value));
    for (const r of rates) {
      const old = (r.value === 19.6 && (r.decimals >= 1 || r.percent)) || (r.value === 7 && (r.percent || r.decimals >= 1));
      if (old && !/\b20(0\d|1[0-3])\b/.test(l.text))
        push(
          "oldRate",
          "notice",
          t("Taux de TVA périmé"),
          t("Les taux de 19,6 % et de 7 % ont été remplacés par 20 % et 10 % au 1er janvier 2014. Un document récent qui les applique est erroné ou a été établi avec un modèle ancien."),
          `${where(l)}${ocrNote(l)}`,
        );
    }
    const others = ns.filter((n) => !rates.includes(n) && !n.percent && !n.negative && n.decimals === 2);
    if (rates.length && others.length === 2) {
      const [a, b] = others;
      const big = a.value >= b.value ? a : b;
      const small = big === a ? b : a;
      const match = rates.some((r) => close((big.value * r.value) / 100, small.value, 0.002));
      if (!match && big.value > 0 && small.value / big.value < 0.35)
        push(
          "rate",
          l.ocr ? "notice" : "warning",
          t("Montant de TVA incohérent"),
          t("Le montant de TVA ne correspond pas à la base multipliée par le taux indiqué."),
          t("{w} : {base} × {r} % = {calc}, et non {shown}{o}", { w: where(l), base: big.raw, r: rates[0].raw, calc: fmt((big.value * rates[0].value) / 100), shown: small.raw, o: ocrNote(l) }),
        );
    }
  }
}

function identifiersCheck(lines: Line[], push: Push) {
  const sirets: { l: Line; siren: string; labelled: boolean }[] = [];
  for (const l of lines) {
    for (const m of l.text.matchAll(/siret\D{0,12}((?:\d[ . ]?){13}\d)/gi)) {
      const d = m[1].replace(/\D/g, "");
      sirets.push({ l, siren: d.slice(0, 9), labelled: true });
      if (!siretValid(d))
        push("siret", "notice", t("Numéro SIRET invalide"), t("La clé de contrôle du numéro SIRET est fausse : chiffre mal recopié ou modifié."), `${where(l)} : ${d}${ocrNote(l)}`);
    }
    for (const m of l.text.matchAll(/\b(?:siren|r\.?\s?c\.?\s?s\.?)\b[^\d]{0,30}((?:\d[ . ]?){8}\d)(?![ . ]?\d)/gi)) {
      const d = m[1].replace(/\D/g, "");
      if (d.length !== 9) continue;
      sirets.push({ l, siren: d, labelled: false });
      if (!sirenValid(d))
        push("siren", "notice", t("Numéro SIREN invalide"), t("La clé de contrôle du numéro SIREN est fausse : chiffre mal recopié ou modifié."), `${where(l)} : ${d}${ocrNote(l)}`);
    }
  }
  for (const l of lines) {
    for (const m of l.text.matchAll(/\bFR[  ]?(\d{2})[  ]?((?:\d[  ]?){8}\d)(?![  ]?\d)/g)) {
      const key = m[1];
      const siren = m[2].replace(/\D/g, "");
      if (tvaKey(siren) !== key)
        push("tva", "notice", t("Numéro de TVA intracommunautaire invalide"), t("La clé du numéro de TVA ne correspond pas au SIREN qu'il contient."), t("{w} : FR {k} {s}, clé attendue {e}{o}", { w: where(l), k: key, s: siren, e: tvaKey(siren), o: ocrNote(l) }));
      else {
        // Comparaison avec un SIRET voisin seulement (même bloc de la page) : un document cite souvent plusieurs entreprises.
        const near = sirets.filter((s) => s.labelled && s.l.page === l.page && Math.abs(s.l.base - l.base) <= 2 * l.h);
        if (near.length && !near.some((s) => s.siren === siren))
          push("tvaSiren", "notice", t("N° de TVA et SIRET voisins de deux entreprises différentes"), t("Le SIREN contenu dans le n° de TVA n'est pas celui du SIRET indiqué sur la même ligne ou la ligne voisine."), t("{w} : TVA {s}, SIRET {list}", { w: where(l), s: siren, list: [...new Set(near.map((x) => x.siren))].join(", ") }));
      }
    }
    for (const m of l.text.matchAll(/\b([A-Z]{2}\d{2}(?:[  ]?[A-Z0-9*]{4}){3,7}(?:[  ]?[A-Z0-9*]{1,4})?)\b/g)) {
      const iban = m[1].replace(/\s/g, "");
      if (!IBAN_COUNTRIES.has(iban.slice(0, 2))) continue;
      if (iban.length < 15 || /X{2,}|\*/.test(iban.slice(4))) continue; // IBAN masqué
      const context = lines.filter((o) => o.page === l.page && Math.abs(o.base - l.base) < 3 * l.h).map((o) => o.text).join(" ");
      if (!/iban|rib|bic|banque|virement/i.test(context)) continue;
      if (iban.startsWith("FR") && iban.length !== 27) continue;
      if (!ibanValid(iban))
        push("iban", "notice", t("IBAN invalide"), t("La clé de contrôle de l'IBAN est fausse : chiffre mal recopié ou modifié. Un IBAN modifié est le signe classique d'une fraude au changement de coordonnées bancaires."), `${where(l)} : ${iban}${ocrNote(l)}`);
    }
  }
}

function datesCheck(lines: Line[], push: Push) {
  for (const l of lines) {
    for (const m of l.text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.]((?:19|20)\d{2})\b/g)) {
      const [d, mo, y] = [+m[1], +m[2], +m[3]];
      const date = new Date(y, mo - 1, d);
      if (mo < 1 || mo > 12 || date.getMonth() !== mo - 1 || date.getDate() !== d)
        push("date", "notice", t("Date impossible"), t("Le document contient une date qui n'existe pas dans le calendrier."), `${where(l)} : ${m[0]}${ocrNote(l)}`);
    }
  }
}

function typographyCheck(lines: Line[], push: Push) {
  const pages = new Map<number, Line[]>();
  for (const l of lines) pages.set(l.page, [...(pages.get(l.page) ?? []), l]);
  for (const [page, ls] of pages) {
    const toks = ls.flatMap((l) => l.toks);
    // Police isolée : une police qui ne sert, sur la page, qu'à un ou deux montants.
    const byFont = new Map<string, Tok[]>();
    for (const tk of toks) if (tk.font) byFont.set(tk.font, [...(byFont.get(tk.font) ?? []), tk]);
    if (byFont.size >= 2 && toks.length >= 15) {
      for (const [font, list] of byFont) {
        if (list.length > 2 || !list.every((tk) => AMOUNT.test(tk.text))) continue;
        // Zéros et totaux mis en valeur (plus grands, ou sur une ligne de total) : police isolée normale.
        const pageH = median(toks.map((x) => x.h));
        const lineOf = (tk: Tok) => ls.find((l) => l.toks.includes(tk));
        if (list.some((tk) => parseNumbers(tk.text)[0]?.value === 0 || tk.h > pageH * 1.15 || /total|net|payer|montant|solde/i.test(lineOf(tk)?.text ?? ""))) continue;
        push(
          "font",
          "notice",
          t("Montant écrit dans une police isolée"),
          t("Un montant est écrit dans une police que rien d'autre n'utilise sur la page : il a pu être ajouté ou remplacé après coup."),
          t("p. {n} : {list} (police {f})", { n: page, list: list.map((tk) => `« ${tk.text.trim()} »`).join(", "), f: font }),
        );
      }
    }
    // Montants d'une autre taille (et, sur un scan, décalés) que les autres montants de leur ligne.
    for (const l of ls) {
      const nums = l.toks.filter((tk) => AMOUNT.test(tk.text));
      if (nums.length < 2) continue;
      const h = median(nums.map((tk) => tk.h));
      const base = median(nums.map((tk) => tk.base));
      for (const tk of nums) {
        const size = Math.abs(tk.h - h) / h;
        const shift = Math.abs(tk.base - base) / h;
        if (size > 0.25 || (l.ocr && shift > 0.3)) {
          push(
            "typo",
            "notice",
            t("Montant d'une autre taille ou décalé"),
            t("Sur une même ligne, un montant n'a pas la taille ou l'alignement des autres : il a pu être collé ou réécrit."),
            t("p. {n} : « {txt} » ({s} % de taille, décalage {d} % de la hauteur){o}", { n: page, txt: tk.text.trim(), s: Math.round((tk.h / h - 1) * 100), d: Math.round(shift * 100), o: ocrNote(l) }),
          );
        }
      }
    }
  }
}

/** Tous les contrôles de contenu, regroupés par type d'indice. */
export function contentFindings(lines: Line[]): Finding[] {
  const groups = new Map<string, { severity: "warning" | "notice" | "info"; title: string; detail: string; items: string[] }>();
  const push: Push = (key, severity, title, detail, item) => {
    const g = groups.get(key) ?? { severity, title, detail, items: [] };
    if (severity === "warning") g.severity = "warning";
    if (!g.items.includes(item)) g.items.push(item);
    groups.set(key, g);
  };
  amountsCheck(lines, push);
  identifiersCheck(lines, push);
  datesCheck(lines, push);
  typographyCheck(lines, push);
  return [...groups.values()].map((g) => ({
    severity: g.severity,
    title: g.title,
    detail: g.detail,
    evidence: g.items.slice(0, 10).join("  |  ") + (g.items.length > 10 ? t("  |  et {n} autre(s)", { n: g.items.length - 10 }) : ""),
  }));
}
