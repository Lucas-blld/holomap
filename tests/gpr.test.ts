import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseDaily, parseMonthly } from "../server/gpr";

/** Classeur Excel minimal au format des fichiers des auteurs. */
function xls(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "biff8" }) as Buffer;
}

describe("indice GPR", () => {
  it("lit le fichier quotidien et garde les derniers jours, triés", () => {
    const buf = xls([
      ["DAY", "N10D", "GPRD", "GPRD_ACT", "GPRD_THREAT", "date", "GPRD_MA30", "GPRD_MA7", "event", "var_name", "var_label"],
      ["20261213", 300, 120.04, 90.1, 150.26, 46369, 130.2, 125.55, "", "", ""],
      ["20261212", 300, 89.33, 103.9, 74.28, 46368, 134.0, 136.74, "", "", ""],
      ["20261214", 361, 73.41, 91.48, 76.3, 46370, 131.77, 119.97, "", "", ""],
    ]);
    const d = parseDaily(buf, 2);
    expect(d.map((x) => x.date)).toEqual(["2026-12-13", "2026-12-14"]);
    expect(d[1]).toEqual({ date: "2026-12-14", gpr: 73.4, threat: 76.3, act: 91.5, ma7: 120, ma30: 131.8 });
  });

  it("lit les indices par pays (codes ISO-2) avec leur moyenne 1985-2019", () => {
    const buf = xls([
      ["month", "GPR", "GPRC_ISR", "GPRC_FRA", "var_name"],
      [1, null, null, 0.5, "month"], // ligne descriptive des colonnes
      [31048, 100, 1, 0.2, ""], // 1985-01
      [43466, 100, 3, 0.4, ""], // 2019-01
      [46327, 119, 6, null, ""], // 2026-11
    ]);
    const c = parseMonthly(buf);
    expect(c.IL).toEqual({ month: "2026-11", share: 6, avg: 2, recent: [1, 3, 6] });
    expect(c.FR?.month).toBe("2019-01");
    expect(c.US).toBeUndefined();
  });

  it("refuse un fichier sans les colonnes attendues", () => {
    expect(() => parseDaily(xls([["A", "B"], [1, 2]]))).toThrow(/GPR/);
  });
});
