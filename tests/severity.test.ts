import { describe, expect, it } from "vitest";
import { defaultCategory, defaultSeverity } from "../server/collector/severity";
import { defaultEnrichment } from "../server/collector/enrich";

describe("defaultSeverity", () => {
  it("donne 1 à une information courante", () => {
    expect(defaultSeverity({ title: "Museum opens new wing dedicated to modern art" })).toBe(1);
  });

  it("donne au moins 3 à un séisme", () => {
    expect(defaultSeverity({ title: "Earthquake of magnitude 6.1 hits central Italy" })).toBeGreaterThanOrEqual(3);
  });

  it("monte avec le bilan humain", () => {
    const low = defaultSeverity({ title: "Bus crash kills 3 people" });
    const high = defaultSeverity({ title: "Floods: 150 people killed after record rainfall" });
    expect(high).toBeGreaterThan(low);
    expect(high).toBeGreaterThanOrEqual(4);
  });

  it("reconnaît le français", () => {
    expect(defaultSeverity({ title: "Attentat : 25 morts dans un marché" })).toBeGreaterThanOrEqual(3);
  });

  it("ne dépasse pas 4 sans mot-clé critique, même très repris", () => {
    expect(defaultSeverity({ title: "Shooting at a mall leaves 12 dead", mentions: 500, goldstein: -10 })).toBe(4);
  });

  it("reste entre 1 et 5", () => {
    const s = defaultSeverity({ title: "Massive earthquake and tsunami: 300 people killed", mentions: 900, goldstein: -10 });
    expect(s).toBe(5);
  });

  it("ne confond pas un mot contenu dans un autre", () => {
    // « coup » ne doit pas être trouvé dans « couple », ni « war » dans « award ».
    expect(defaultSeverity({ title: "Couple wins award for coupon app" })).toBe(1);
    expect(defaultCategory("Couple wins award for coupon app")).not.toBe("conflit");
  });

  it("ne classe pas « nucléaire » civil en critique", () => {
    expect(defaultSeverity({ title: "France announces eight more nuclear reactors" })).toBeLessThan(3);
  });
});

describe("defaultCategory", () => {
  it.each([
    ["Earthquake rattles Tokyo", "catastrophe"],
    ["Missile strike hits military base", "conflit"],
    ["Cholera outbreak spreads in refugee camps", "sante"],
    ["Stocks tumble as inflation fears grow", "economie"],
    ["New AI chip unveiled by semiconductor maker", "technologie"],
    ["Parliament votes on new government", "politique"],
    ["Something completely unrelated", "politique"],
  ])("« %s » → %s", (title, cat) => {
    expect(defaultCategory(title)).toBe(cat);
  });
});

describe("defaultEnrichment (repli sans Claude)", () => {
  it("garde l'article avec des valeurs par défaut", () => {
    const e = defaultEnrichment({ title: "Floods hit Kenya after heavy rains", sourceName: "BBC World" });
    expect(e.fromClaude).toBe(false);
    expect(e.titleFr).toBe("Floods hit Kenya after heavy rains");
    expect(e.category).toBe("catastrophe");
    expect(e.place).toBe("Kenya");
    expect(e.summaryFr.length).toBeGreaterThan(0);
    expect(e.titleEn).toBe("Floods hit Kenya after heavy rains");
    expect(e.summaryEn).toBe("Article from BBC World. Open the source for details.");
  });
});
