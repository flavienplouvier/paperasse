import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { analyzeIntegrity, buildIntegrityReportPdf } from "./tamper";

const bytesOf = (s: string) => new TextEncoder().encode(s);
const has = (r: { findings: { title: string }[] }, part: string) => r.findings.some((f) => f.title.includes(part));

describe("détection des traces de modification", () => {
  it("un PDF neuf, enregistré une seule fois, ne montre aucun indice", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const now = new Date();
    doc.setCreationDate(now);
    doc.setModificationDate(now);
    const r = await analyzeIntegrity(await doc.save());
    expect(r.score).toBe(0);
    expect(r.signed).toBe(false);
    expect(r.summary).toContain("Aucun indice");
  });

  it("signale un enregistrement par ajouts successifs avec les offsets", async () => {
    const raw = "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n2 0 obj<<>>endobj\ntrailer<</Root 1 0 R /Prev 10>>\n%%EOF\n";
    const r = await analyzeIntegrity(bytesOf(raw));
    expect(has(r, "ajouts successifs")).toBe(true);
    expect(r.score).toBeGreaterThan(0);
    expect(r.findings.find((f) => f.title.includes("ajouts"))?.evidence).toMatch(/révisions/);
  });

  it("signale une modification postérieure à la création avec l'écart", async () => {
    const raw = "%PDF-1.7\n/CreationDate (D:20260101120000+01'00')\n/ModDate (D:20261130200000+01'00')\n%%EOF\n";
    const r = await analyzeIntegrity(bytesOf(raw));
    const f = r.findings.find((x) => x.title.includes("Modifié après"));
    expect(f).toBeTruthy();
    expect(f!.evidence).toMatch(/Création.*modification/);
  });

  it("compare l'identifiant d'origine et l'identifiant de version", async () => {
    expect(has(await analyzeIntegrity(bytesOf("%PDF-1.7\ntrailer<</ID [<AAAA1111> <BBBB2222>]>>\n%%EOF\n")), "Identifiant de version modifié")).toBe(true);
    expect(has(await analyzeIntegrity(bytesOf("%PDF-1.7\ntrailer<</ID [<AAAA1111> <AAAA1111>]>>\n%%EOF\n")), "Identifiant d'origine conservé")).toBe(true);
  });

  it("avertit qu'un document signé ne doit pas être modifié", async () => {
    const r = await analyzeIntegrity(bytesOf("%PDF-1.7\n5 0 obj<</Type /Sig /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 200 300]>>endobj\n%%EOF\n"));
    expect(has(r, "signé électroniquement")).toBe(true);
    expect(r.signed).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(45);
  });

  it("repère le marqueur d'édition de texte d'Acrobat", async () => {
    expect(has(await analyzeIntegrity(bytesOf("%PDF\n<</TouchUp_TextEdit true>>\n%%EOF\n")), "Texte retouché avec Acrobat")).toBe(true);
  });

  it("repère du texte ajouté dans une police déjà présente", async () => {
    expect(has(await analyzeIntegrity(bytesOf("%PDF\n/BaseFont /ABCDEF+Arial\n/BaseFont /GHIJKL+Arial\n%%EOF\n")), "Texte ajouté")).toBe(true);
  });

  it("repère un historique d'édition dans les métadonnées XMP", async () => {
    const raw = "%PDF\n<xmpMM:History><rdf:Seq><rdf:li><stEvt:action>saved</stEvt:action><stEvt:when>2026-11-30T20:00:00+01:00</stEvt:when></rdf:li></rdf:Seq></xmpMM:History>\n%%EOF\n";
    const f = (await analyzeIntegrity(bytesOf(raw))).findings.find((x) => x.title.includes("Historique"));
    expect(f?.evidence).toContain("saved");
  });

  it("garde action, date et logiciel alignés dans l'historique XMP (formes élément et attribut)", async () => {
    const raw = `%PDF
<xmpMM:History><rdf:Seq>
<rdf:li stEvt:action="created" stEvt:when="2026-09-30T18:14:37+02:00" stEvt:softwareAgent="Scanner"/>
<rdf:li rdf:parseType="Resource"><stEvt:action>converted</stEvt:action><stEvt:parameters>x</stEvt:parameters></rdf:li>
<rdf:li rdf:parseType="Resource"><stEvt:action>edited</stEvt:action><stEvt:when>2026-11-25T11:45:27+01:00</stEvt:when></rdf:li>
</rdf:Seq></xmpMM:History>
%%EOF`;
    const f = (await analyzeIntegrity(bytesOf(raw))).findings.find((x) => x.title.includes("Historique"));
    expect(f?.evidence).toBe("created @ 2026-09-30T18:14:37+02:00 (Scanner)  |  converted  |  edited @ 2026-11-25T11:45:27+01:00");
  });

  it("produit un compte rendu PDF lisible", async () => {
    const r = await analyzeIntegrity(bytesOf("%PDF-1.7\n/CreationDate (D:20260101120000Z)\n/ModDate (D:20261130200000Z)\ntrailer<</ID [<AA> <BB>]>>\n%%EOF\n"));
    const pdf = await buildIntegrityReportPdf("devis.pdf", r);
    const out = await PDFDocument.load(pdf);
    expect(out.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(out.getTitle()).toContain("intégrité");
  });
});
