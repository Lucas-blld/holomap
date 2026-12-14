import { describe, expect, it } from "vitest";
import { MAX_ALERT_AGE_MS, shouldNotify } from "../server/collector/notify";
import { Repo, openDb } from "../server/db";
import { ageAlpha } from "../client/src/store";
import type { Severity } from "../shared/types";

const now = Date.parse("2026-12-09T12:00:00Z");
const at = (minutesAgo: number): string => new Date(now - minutesAgo * 60000).toISOString();

describe("shouldNotify", () => {
  it.each([1, 2])("n'alerte pas pour une gravité %i", (s) => {
    expect(shouldNotify({ severity: s as Severity, occurredAt: at(5) }, true, now)).toBe(false);
  });

  it.each([3, 4, 5])("alerte pour une gravité %i", (s) => {
    expect(shouldNotify({ severity: s as Severity, occurredAt: at(5) }, true, now)).toBe(true);
  });

  it("n'alerte jamais deux fois", () => {
    expect(shouldNotify({ severity: 5, occurredAt: at(5) }, false, now)).toBe(false);
  });

  it("n'alerte pas pour un événement trop ancien", () => {
    expect(shouldNotify({ severity: 5, occurredAt: new Date(now - MAX_ALERT_AGE_MS - 60000).toISOString() }, true, now)).toBe(false);
  });

  it("refuse une date invalide", () => {
    expect(shouldNotify({ severity: 5, occurredAt: "pas une date" }, true, now)).toBe(false);
  });
});

describe("file de diffusion (base SQLite)", () => {
  const base = {
    summary: "Résumé",
    category: "catastrophe" as const,
    lat: 10,
    lon: 20,
    place: "Lieu",
    country: "XX",
    sources: [],
  };

  it("diffuse une fois chaque nouvel événement, avec alerte seulement si gravité ≥ 3", () => {
    const repo = new Repo(openDb(":memory:"));
    const occurredAt = new Date().toISOString();
    repo.insertEvent({ ...base, title: "Mineur", rawTitle: "Minor", severity: 2, occurredAt });
    repo.insertEvent({ ...base, title: "Majeur", rawTitle: "Major", severity: 4, occurredAt });
    repo.insertEvent({ ...base, title: "Démo", rawTitle: "Demo", severity: 5, occurredAt, silent: true });

    const first = repo.takeUnbroadcast();
    expect(first).toHaveLength(3);
    const byTitle = Object.fromEntries(first.map((x) => [x.event.title, x.alert]));
    expect(byTitle).toEqual({ Mineur: false, Majeur: true, Démo: false });
    expect(repo.takeUnbroadcast()).toHaveLength(0);
  });

  it("rediffuse une mise à jour sans réalerter", () => {
    const repo = new Repo(openDb(":memory:"));
    const id = repo.insertEvent({ ...base, title: "Majeur", rawTitle: "Major", severity: 4, occurredAt: new Date().toISOString() });
    repo.takeUnbroadcast();
    repo.mergeIntoEvent(id, [{ name: "BBC", url: "https://example.com/x", title: "x", publishedAt: new Date().toISOString() }], 4);
    const again = repo.takeUnbroadcast();
    expect(again).toHaveLength(1);
    expect(again[0]!.alert).toBe(false);
    expect(again[0]!.event.sources).toHaveLength(1);
  });

  it("une gravité relevée à 3 déclenche l'alerte", () => {
    const repo = new Repo(openDb(":memory:"));
    const id = repo.insertEvent({ ...base, title: "Petit", rawTitle: "Small", severity: 2, occurredAt: new Date().toISOString() });
    repo.takeUnbroadcast();
    repo.mergeIntoEvent(id, [{ name: "AP", url: "https://example.com/y", title: "y", publishedAt: new Date().toISOString() }], 3);
    const [u] = repo.takeUnbroadcast();
    expect(u?.event.severity).toBe(3);
    expect(u?.alert).toBe(true);
  });
});

describe("estompage selon l'âge", () => {
  const h = 3600_000;
  it("plein jusqu'à 24 h, estompé jusqu'à 72 h, masqué après", () => {
    expect(ageAlpha(2 * h, 24)).toBe(1);
    expect(ageAlpha(48 * h, 168)).toBeGreaterThan(0.25);
    expect(ageAlpha(48 * h, 168)).toBeLessThan(1);
    expect(ageAlpha(80 * h, 24)).toBe(0);
    expect(ageAlpha(80 * h, 168)).toBeGreaterThan(0); // période 7 j demandée explicitement
  });
});
