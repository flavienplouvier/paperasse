import { describe, expect, it } from "vitest";
import { buildLines, contentFindings, ibanValid, parseNumbers, siretValid, tvaKey, type Tok } from "./contentChecks";

/** Construit une ligne de fragments : chaque colonne est séparée par un grand écart (tabulation). */
function row(page: number, y: number, cols: string[], opts: { h?: number; font?: string; ocr?: boolean; fonts?: (string | undefined)[] } = {}): Tok[] {
  const h = opts.h ?? 10;
  let x = 40;
  return cols.map((text, i) => {
    const w = text.length * h * 0.5;
    const tok: Tok = { text, x0: x, x1: x + w, base: y, h, page, font: opts.fonts?.[i] ?? opts.font, ocr: opts.ocr };
    x += w + 3 * h;
    return tok;
  });
}
const titles = (toks: Tok[]) => contentFindings(buildLines(toks)).map((f) => f.title);

describe("contrôles de contenu", () => {
  it("lit les montants français, anglais et les pourcentages", () => {
    const ns = parseNumbers("Terrassement\t24,000\t90,000\t2 160,00");
    expect(ns.map((n) => n.value)).toEqual([24, 90, 2160]);
    expect(parseNumbers("1\t12 427,56\t19,60\t2 435,80").map((n) => n.value)).toEqual([1, 12427.56, 19.6, 2435.8]);
    expect(parseNumbers("Total 1.234,56 et 1,234.56 puis 20 %").map((n) => [n.value, n.percent])).toEqual([
      [1234.56, false],
      [1234.56, false],
      [20, true],
    ]);
    expect(parseNumbers("Devis du 10/11/2026 à 12:30").map((n) => n.value)).toEqual([]);
  });

  it("vérifie les clés du SIRET (et l'exception La Poste), de l'IBAN et de la TVA", () => {
    expect(siretValid("51895472200014")).toBe(true);
    expect(siretValid("51895472200015")).toBe(false);
    expect(siretValid("35600000000048")).toBe(true); // siège de La Poste (clé de Luhn)
    expect(siretValid("35600000010000")).toBe(true); // établissement de La Poste : somme des chiffres multiple de 5
    expect(siretValid("12300000010000")).toBe(false);
    expect(ibanValid("FR76 3000 6000 0112 3456 7890 189")).toBe(true);
    expect(ibanValid("FR76 3000 6000 0112 3456 7890 188")).toBe(false);
    expect(tvaKey("518954722")).toBe("16");
  });

  it("devis cohérent : aucun indice", () => {
    const toks = [
      ...row(1, 700, ["Terrassement d'une plateforme", "40,000", "110,000", "4 400,00"]),
      ...row(1, 680, ["Ouverture des fondations", "16,000", "110,000", "1 760,00"]),
      ...row(1, 600, ["Total HT", "6 160,00"]),
      ...row(1, 585, ["Code", "Base HT", "Taux TVA", "Montant TVA"]),
      ...row(1, 570, ["5", "6 160,00", "20,00", "1 232,00"]),
      ...row(1, 555, ["Total TVA", "1 232,00"]),
      ...row(1, 540, ["Total TTC", "7 392,00"]),
      ...row(1, 525, ["NET A PAYER", "7 392,00"]),
      ...row(1, 100, ["SIRET : 518 954 722 00014", "TVA FR16518954722"]),
    ];
    expect(titles(toks)).toEqual([]);
  });

  it("repère des totaux incohérents, sans juger les lignes de détail (colonnes incertaines)", () => {
    const toks = [
      ...row(1, 700, ["Terrassement", "40,000", "110,000", "4 900,00"]),
      ...row(1, 680, ["Fondations", "16,000", "110,000", "1 760,00"]),
      ...row(1, 600, ["Total HT", "6 160,00"]),
      ...row(1, 555, ["Total TVA", "1 232,00"]),
      ...row(1, 540, ["Total TTC", "7 892,00"]),
    ];
    const f = contentFindings(buildLines(toks));
    expect(f.some((x) => x.title === "Ligne de détail incohérente" || x.title === "La somme des lignes dépasse le total HT")).toBe(false);
    expect(f.find((x) => x.title === "Totaux incohérents")?.evidence).toContain("7 392,00");
    expect(f.find((x) => x.title === "Totaux incohérents")?.severity).toBe("warning");
  });

  it("signale la TVA à 19,6 % et vérifie base × taux", () => {
    const toks = [
      ...row(1, 600, ["Code", "Base HT", "Taux TVA", "Montant TVA"]),
      ...row(1, 585, ["1", "12 427,56", "19,60", "2 435,80"]),
      ...row(1, 570, ["5", "560,00", "20,00", "112,00"]),
      ...row(1, 400, ["Devis du 10/11/2026"]),
    ];
    const f = contentFindings(buildLines(toks));
    expect(f.find((x) => x.title === "Taux de TVA périmé")?.evidence).toContain("19,60");
    expect(f.some((x) => x.title === "Montant de TVA incohérent")).toBe(false);
    const wrong = contentFindings(buildLines(row(1, 585, ["Taux TVA", "12 427,56", "20,00", "2 435,80"])));
    expect(wrong.find((x) => x.title === "Montant de TVA incohérent")?.evidence).toContain("2 485,51");
  });

  it("repère SIRET, IBAN, n° de TVA et dates faux", () => {
    const toks = [
      ...row(1, 700, ["SIRET : 518 954 722 00015"]),
      ...row(1, 680, ["N° TVA : FR12 518954722"]),
      ...row(1, 660, ["IBAN : FR76 3000 6000 0112 3456 7890 188"]),
      ...row(1, 640, ["Fait le 31/04/2026"]),
    ];
    expect(titles(toks).sort()).toEqual(["Date impossible", "IBAN invalide", "Numéro SIRET invalide", "Numéro de TVA intracommunautaire invalide"].sort());
  });

  it("repère un montant dans une police isolée et un montant décalé sur un scan", () => {
    const body = Array.from({ length: 16 }, (_, i) => row(1, 780 - i * 14, ["Ligne de texte ordinaire", "12,00"], { font: "g_f1" })).flat();
    const total = row(1, 500, ["Ouverture des fondations", "15 585,07"], { fonts: ["g_f1", "g_f9"] });
    expect(titles([...body, ...total])).toContain("Montant écrit dans une police isolée");
    // Sur un scan (OCR), un montant collé est souvent décalé de la ligne de base.
    const shifted = [...row(1, 300, ["Fondations", "90,00", "4 400,00"], { ocr: true }), { text: "2 160,00", x0: 400, x1: 440, base: 303.5, h: 10, page: 1, ocr: true }];
    expect(titles(shifted)).toContain("Montant d'une autre taille ou décalé");
  });

  it("ne prend pas pour des anomalies les cas réels rencontrés", () => {
    const toks = [
      // Devis numéroté par lots : « 1.1.1 » n'est pas une quantité.
      ...row(4, 700, ["1.1.1", "Terrassement en pleine masse", "m3", "85,00", "32,00", "2 720,00"]),
      ...row(4, 685, ["1.1.2", "Évacuation des terres", "m3", "60,00", "18,50", "1 110,00"]),
      // IBAN masqué d'un bulletin de paie.
      ...row(1, 700, ["IBAN : FR76 3000 3015 150X XXXX XX97 977"]),
      // Colonne de TVA sur une ligne de détail cohérente (4 × 805,00 = 3 220,00).
      ...row(2, 650, ["Fenêtre PVC deux vantaux", "4 u", "805,00 €", "20 %", "3 220,00 €"]),
      // Valeurs d'une étude thermique, pas une ligne de devis.
      ...row(1, 630, ["Bbio", "27,400", "50,000", "45,20"]),
      // Pénalités de retard et numéros de modules.
      ...row(1, 610, ["Taux de refinancement majoré de 7 points"]),
      ...row(1, 590, ["Modules B1 à B7 Total cycle"]),
      // Plusieurs taux de TVA : HT + « dont TVA » = TTC.
      ...row(1, 500, ["Total HT", "3 307,90 €"]),
      ...row(1, 485, ["TVA 20 %", "497,22 €"]),
      ...row(1, 470, ["Coût total TTC", "3 969,48 €"]),
      ...row(1, 455, ["Dont TVA", "661,58 €"]),
      // Bulletin de paie : cotisation = base × taux %, et ligne « Totaux ».
      ...row(3, 420, ["MATERNITE INVALIDITE DECES", "4043,27", "7,000", "283,03"]),
      ...row(3, 405, ["Totaux", "2 292,85", "488,36", "972,94"]),
      // Récapitulatif HT / TTC par poste, et référence de mandat bancaire.
      ...row(1, 390, ["5 Outillage achat et location", "226,80 €", "272,16 €"]),
      ...row(1, 375, ["Virement SEPA REF.MANDAT: ++GP201310201071765831"]),
      // Attestation d'assurance : TVA de l'assureur, SIRET de l'assuré ailleurs sur la page.
      ...row(1, 300, ["SIRET : 531 912 830 00001"]),
      ...row(1, 60, ["AXA France IARD. 722 057 460 R.C.S. Nanterre. TVA intracommunautaire n° FR 14 722 057 460"]),
    ];
    expect(titles(toks)).toEqual([]);
  });

  it("n'alerte pas sur un texte lu par OCR, il le signale comme indice à vérifier", () => {
    const toks = [...row(1, 600, ["Total HT", "6 160,00"], { ocr: true }), ...row(1, 585, ["Total TVA", "1 232,00"], { ocr: true }), ...row(1, 570, ["Total TTC", "7 892,00"], { ocr: true })];
    const f = contentFindings(buildLines(toks)).find((x) => x.title === "Totaux incohérents");
    expect(f?.severity).toBe("notice");
    expect(f?.evidence).toContain("OCR");
  });
});
