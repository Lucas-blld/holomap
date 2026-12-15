import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Repo, openDb } from "../server/db";
import { genericSummaryEn } from "../server/collector/enrich";

describe("titres en anglais (bouton FR / EN)", () => {
  it("ajoute les colonnes à une base existante et renvoie titleEn / summaryEn", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "holomap-")), "old.db");
    // Base créée avant la traduction : pas de colonnes title_en / summary_en.
    const old = new Database(file);
    old.exec(`CREATE TABLE events (id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL, category TEXT NOT NULL,
      severity INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, place TEXT NOT NULL, country TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, raw_title TEXT NOT NULL DEFAULT '',
      video_json TEXT, video_checked INTEGER NOT NULL DEFAULT 0, notify INTEGER NOT NULL DEFAULT 0,
      alerted INTEGER NOT NULL DEFAULT 0, broadcast_at TEXT, demo INTEGER NOT NULL DEFAULT 0)`);
    old.prepare(`INSERT INTO events (id, title, summary, category, severity, lat, lon, place, occurred_at, created_at, updated_at)
      VALUES ('a', 'Ancien', 'Résumé', 'conflit', 3, 1, 2, 'Gaza', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run();
    old.close();

    const repo = new Repo(openDb(file));
    const before = repo.getEvent("a")!;
    expect(before.titleEn).toBeUndefined();
    const id = repo.insertEvent({
      title: "Frappe à Gaza", summary: "Résumé.", titleEn: "Strike in Gaza", summaryEn: "Summary.",
      category: "conflit", severity: 3, lat: 31.5, lon: 34.4, place: "Gaza", country: "PS",
      occurredAt: "2026-12-15T08:00:00Z", rawTitle: "Strike in Gaza", sources: [],
    });
    const ev = repo.getEvent(id)!;
    expect(ev.title).toBe("Frappe à Gaza");
    expect(ev.titleEn).toBe("Strike in Gaza");
    expect(ev.summaryEn).toBe("Summary.");

    // Rattrapage : seul l'ancien événement attend sa traduction ; une fois traduit, il sort de la liste.
    expect(repo.untranslated("2026-11-01T00:00:00Z", 10).map((r) => r.id)).toEqual(["a"]);
    expect(repo.untranslated("2026-12-10T00:00:00Z", 10)).toEqual([]);
    repo.setTranslation("a", "Old one", "Summary in English.");
    expect(repo.getEvent("a")!.titleEn).toBe("Old one");
    expect(repo.untranslated("2026-11-01T00:00:00Z", 10)).toEqual([]);

    // Rattrapage d'analyse : un événement resté avec le titre de sa source est repris, puis sort de la liste.
    const raw = repo.insertEvent({
      title: "Strike hits Beirut suburb", summary: "Article de Reuters. Ouvre la source pour lire le détail.",
      titleEn: "Strike hits Beirut suburb", summaryEn: "Article from Reuters. Open the source for details.",
      category: "conflit", severity: 2, lat: 33.8, lon: 35.5, place: "Beirut", country: "LB",
      occurredAt: "2026-12-15T09:00:00Z", rawTitle: "Strike hits Beirut suburb", sources: [],
    });
    expect(repo.unanalyzed("2026-12-14T00:00:00Z", 10).map((r) => r.id)).toEqual([raw]);
    repo.setAnalysis(raw, {
      title: "Frappe sur la banlieue de Beyrouth", summary: "Résumé.", titleEn: "Strike on Beirut suburb", summaryEn: "Summary.",
      category: "conflit", severity: 4,
    });
    const done = repo.getEvent(raw)!;
    expect([done.title, done.titleEn, done.severity]).toEqual(["Frappe sur la banlieue de Beyrouth", "Strike on Beirut suburb", 4]);
    expect(repo.unanalyzed("2026-12-14T00:00:00Z", 10)).toEqual([]);
  });

  it("traduit sans IA le résumé générique", () => {
    expect(genericSummaryEn("Article de Reuters. Ouvre la source pour lire le détail.")).toBe(
      "Article from Reuters. Open the source for details.",
    );
    expect(genericSummaryEn("Un vrai résumé.")).toBeNull();
  });
});
