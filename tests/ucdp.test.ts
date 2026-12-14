import { describe, expect, it } from "vitest";
import { aggregateCsv, buildUcdp, ucdpCountry } from "../server/ucdp";

const CSV = `id,date_start,latitude,longitude,country,best,deaths_civilians
1,2026-10-03 00:00:00.000,15.35,44.2,Yemen (North Yemen),12,3
2,2026-10-20 00:00:00.000,15.5,44.0,Yemen (North Yemen),5,0
3,2026-09-28 00:00:00.000,32.2,35.25,Israel,4,4
4,2026-10-11 00:00:00.000,,,Russia (Soviet Union),2,0
5,"2026-10-12","48.0","37.8","Ukraine","7","1"
`;

describe("violence armée réelle (UCDP)", () => {
  it("attribue le pays d'après les coordonnées, comme le globe, sinon d'après le nom", () => {
    expect(ucdpCountry(15.35, 44.2, "Yemen (North Yemen)")).toBe("YE");
    expect(ucdpCountry(32.2, 35.25, "Israel")).toBe("PS"); // Cisjordanie (Gaza est trop petite pour la carte)
    expect(ucdpCountry(NaN, NaN, "Russia (Soviet Union)")).toBe("RU");
    expect(ucdpCountry(NaN, NaN, "Pays imaginaire")).toBe("??");
  });

  it("additionne événements, morts et civils par mois et par pays", () => {
    const by = {};
    expect(aggregateCsv(CSV, by)).toBe(5);
    const d = buildUcdp({ checkedAt: "", files: [], byMonth: by }, { yy: 26, m: 10 }, "t");
    expect(d.release).toBe("26.0.10");
    expect(d.months).toEqual(["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
    expect(d.countries.YE).toEqual({ events: [0, 0, 0, 0, 0, 2], deaths: [0, 0, 0, 0, 0, 17], civilians: [0, 0, 0, 0, 0, 3] });
    expect(d.countries.PS?.deaths[4]).toBe(4);
    expect(d.world.deaths[5]).toBe(26);
  });

  it("passe à l'année précédente pour une version de janvier", () => {
    const d = buildUcdp({ checkedAt: "", files: [], byMonth: {} }, { yy: 27, m: 1 }, "t");
    expect(d.months[0]).toBe("2026-08");
    expect(d.months.at(-1)).toBe("2027-01");
  });
});
