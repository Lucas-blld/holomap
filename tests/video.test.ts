import { describe, expect, it } from "vitest";
import { UploadMatcher, type Upload } from "../server/collector/video";
import { findPlaceInText } from "../server/collector/geocode";
import { defaultCategory, defaultSeverity } from "../server/collector/severity";

const at = (h: number): string => new Date(Date.parse("2026-12-09T12:00:00Z") + h * 3600_000).toISOString();
const up = (title: string, channel: string, h = 2): Upload => ({ videoId: title.slice(0, 11).padEnd(11, "x"), title, channel, publishedAt: at(h) });

// Un fond de vidéos variées, pour que les mots courants (« strike », « hit ») pèsent peu.
const background: Upload[] = [
  up("Russian strike hits shopping center in northern Ukraine", "Al Arabiya English"),
  up("House passes funding bill as US shutdown deadline nears", "TRT World"),
  up("Storm hits Paraguay capital, power out", "Reuters"),
  up("Ukraine says strike hit Russian refinery", "Reuters"),
  up("Strike action halts trains across France", "FRANCE 24 English"),
  up("UK plan to prevent cyber attacks #CyberAttack #UK #Woolworths", "Channel 4 News"),
  up("Israel strike hits Gaza school", "Al Jazeera English"),
  up("Iran missile test draws condemnation", "DW News"),
];

describe("UploadMatcher", () => {
  const kingdom = up("Kingdom Tower in Saudi capital damaged after Houthi attack", "Middle East Eye");
  const m = new UploadMatcher([...background, kingdom]);

  it("associe une vidéo qui parle du même événement", () => {
    const ev = { titles: ["Houthis hit Saudi Arabia's iconic Kingdom Tower, 13 injuries reported"], place: "Saudi Arabia", occurredAt: at(0) };
    expect(m.match(ev)?.title).toBe(kingdom.title);
  });

  it("utilise tous les titres des sources de l'événement", () => {
    const ev = {
      titles: ["Yemen rebels claim new attack", "Houthi attack damages Kingdom Tower in Saudi capital"],
      place: "Saudi Arabia",
      occurredAt: at(0),
    };
    expect(m.match(ev)?.title).toBe(kingdom.title);
  });

  it("refuse une vidéo qui ne partage que des mots courants", () => {
    const ev = { titles: ["Ukrainian air strike hits Russian port city of Taganrog"], place: "Ukraine", occurredAt: at(0) };
    expect(m.match(ev)).toBeNull();
    const bill = { titles: ["House passes bill to ban US imports of Chinese autos"], place: "", occurredAt: at(0) };
    expect(m.match(bill)).toBeNull();
  });

  it("ignore les hashtags et le nom de la chaîne", () => {
    const ev = { titles: ["Retail giant Woolworths and Australia Post hit by suspected cyber-attacks"], place: "Australia", occurredAt: at(0) };
    expect(m.match(ev)).toBeNull();
  });

  it("refuse une vidéo trop ancienne ou trop tardive", () => {
    const old = new UploadMatcher([...background, up(kingdom.title, kingdom.channel, -30)]);
    const ev = { titles: ["Houthis hit Saudi Arabia's iconic Kingdom Tower"], place: "Saudi Arabia", occurredAt: at(0) };
    expect(old.match(ev)).toBeNull();
  });
});

describe("lieux du Moyen-Orient", () => {
  it.each([
    ["Iran-backed Houthi rebels strike skyscraper in Saudi capital", "Riyadh"],
    ["Houthis hit iconic tower in Saudi Arabia", "Saudi Arabia"],
    ["Houthi projectile hits Riyadh skyscraper injuring at least 13", "Riyadh"],
    ["Saudi-led coalition attacks Houthis after Riyadh strike", "Riyadh"],
    ["Air strikes intensify on Sanaa", "Sanaa"],
    ["Israeli strike kills 5 in Gaza City", "Gaza City"],
    ["Hezbollah supporters clash with riot police", "Lebanon"],
  ])("« %s » → %s", (title, place) => {
    expect(findPlaceInText(title)).toBe(place);
  });
});

describe("frappes militaires et grèves", () => {
  it("une frappe avec un acteur armé est un conflit grave", () => {
    expect(defaultCategory("Iran-backed Houthi rebels strike skyscraper in Saudi capital")).toBe("conflit");
    expect(defaultSeverity({ title: "Iran-backed Houthi rebels strike skyscraper in Saudi capital" })).toBeGreaterThanOrEqual(2);
    expect(defaultSeverity({ title: "Israeli strike kills 5 in Gaza City" })).toBeGreaterThanOrEqual(2);
  });
  it("une grève n'est pas une frappe", () => {
    expect(defaultCategory("Workers strike over pay in Paris")).not.toBe("conflit");
    expect(defaultCategory("Strike at Airbus factory halts production")).not.toBe("conflit");
    expect(defaultSeverity({ title: "Strike at Airbus factory halts production" })).toBe(1);
  });
});
