import { describe, expect, it } from "vitest";
import { findPlaceInText } from "../server/collector/geocode";

describe("findPlaceInText : mots qui sont aussi des propriétés d'Object", () => {
  it.each(["Trump's constructor of chaos", "Why toString matters", "valueOf hasOwnProperty __proto__ constructors"])(
    "« %s » ne renvoie pas de fonction",
    (title) => {
      const r = findPlaceInText(title);
      expect(r === null || typeof r === "string").toBe(true);
    },
  );
});

describe("findPlaceInText : titres de la presse française", () => {
  it.each([
    ["Frappes israéliennes au Liban : au moins 12 morts", "Lebanon"],
    ["Une attaque de drones vise la capitale saoudienne", "Riyadh"],
    ["Les milices pro-iraniennes frappent une base en Irak", "Iraq"],
    ["Le détroit d'Ormuz sous tension", "Strait of Hormuz"],
    ["Explosion à Beyrouth", "Beirut"],
    ["Les Houthis revendiquent un tir vers la mer Rouge", "Red Sea"],
    ["Israël : Eisenkot a trouvé sa coalition", "Israel"],
    ["Le gouvernement syrien annonce une trêve", "Syria"],
  ])("%s → %s", (title, place) => {
    expect(findPlaceInText(title)).toBe(place);
  });

  it("ignore « pro-iranien » quand aucun autre lieu n'est cité", () => {
    expect(findPlaceInText("Des milices pro-iraniennes menacent")).toBeNull();
  });
});

describe("findPlaceInText : dirigeants", () => {
  it("situe un titre qui ne cite qu'un dirigeant", () => {
    expect(findPlaceInText("Netanyahu says he will not resign")).toBe("Israel");
    expect(findPlaceInText("IRGC warns of response")).toBe("Iran");
  });
  it("le lieu cité passe avant le pays du dirigeant", () => {
    expect(findPlaceInText("Netanyahu flies to Washington")).toBe("Washington");
  });
});
