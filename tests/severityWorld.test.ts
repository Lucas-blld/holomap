import { describe, expect, it } from "vitest";
import { defaultSeverity } from "../server/collector/severity";

const sev = (title: string) => defaultSeverity({ title });

describe("gravité = répercussions sur le monde (règles sans IA)", () => {
  it("les propos d'une puissance pèsent : menace, représailles, nucléaire", () => {
    expect(sev("Khamenei vows retaliation against US bases")).toBeGreaterThanOrEqual(3);
    expect(sev("Hezbollah warns Lebanon government over Beirut blockade")).toBeGreaterThanOrEqual(3);
    expect(sev("Russia threatens nuclear response over NATO deployment")).toBeGreaterThanOrEqual(4);
  });
  it("une frappe sur une voie stratégique est importante", () => {
    expect(sev("Houthi rebels strike tanker in the Red Sea")).toBeGreaterThanOrEqual(4);
  });
  it("une frappe dans un conflit en cours n'est pas une information courante", () => {
    expect(sev("Israeli strike kills 12 in Gaza")).toBeGreaterThanOrEqual(3);
  });
  it("une simple déclaration d'un dirigeant clé est au moins notable", () => {
    expect(sev("Netanyahu says he will not resign")).toBe(2);
  });
  it("ce qui n'a pas de portée internationale reste à 1", () => {
    expect(sev("Teachers strike in Paris over pay")).toBe(1);
    expect(sev("Arteta convinced Arsenal can compete with Real")).toBe(1);
  });
});
