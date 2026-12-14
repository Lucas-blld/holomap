import { describe, expect, it } from "vitest";
import { clusterArticles, findExisting, haversineKm, sameEvent, titleSimilarity } from "../server/collector/dedupe";

const t0 = "2026-12-09T10:00:00.000Z";
const plus = (h: number): string => new Date(new Date(t0).getTime() + h * 3600_000).toISOString();

describe("titleSimilarity", () => {
  it("vaut 1 pour deux titres identiques à la casse et aux accents près", () => {
    expect(titleSimilarity("Séisme au Japon : 12 morts", "SEISME au japon : 12 MORTS")).toBe(1);
  });
  it("ignore les mots vides", () => {
    expect(titleSimilarity("The earthquake in Japan", "Earthquake Japan")).toBe(1);
  });
  it("vaut 0 pour des titres sans rapport", () => {
    expect(titleSimilarity("Earthquake hits Japan", "Football final in Madrid")).toBe(0);
  });
});

describe("haversineKm", () => {
  it("donne environ 344 km entre Paris et Londres", () => {
    expect(haversineKm(48.8566, 2.3522, 51.5074, -0.1278)).toBeGreaterThan(330);
    expect(haversineKm(48.8566, 2.3522, 51.5074, -0.1278)).toBeLessThan(360);
  });
});

describe("sameEvent", () => {
  const a = { title: "Strong earthquake strikes northern Japan coast", publishedAt: t0, lat: 38.3, lon: 142.4 };

  it("regroupe deux titres très proches dans la fenêtre de 6 h", () => {
    expect(sameEvent(a, { title: "Strong earthquake strikes coast of northern Japan", publishedAt: plus(2) })).toBe(true);
  });

  it("refuse au-delà de la fenêtre de 6 h", () => {
    expect(sameEvent(a, { title: a.title, publishedAt: plus(7) })).toBe(false);
  });

  it("accepte des titres moyennement proches si les lieux sont à moins de 300 km", () => {
    const b = { title: "Earthquake strikes Japan coast, tsunami warning issued", publishedAt: plus(1), lat: 38.9, lon: 141.6 };
    expect(titleSimilarity(a.title, b.title)).toBeLessThan(0.5);
    expect(sameEvent(a, b)).toBe(true);
  });

  it("refuse des lieux très éloignés même avec des titres proches", () => {
    const b = { title: "Strong earthquake strikes northern Chile coast", publishedAt: plus(1), lat: -20.2, lon: -70.1 };
    expect(sameEvent(a, b)).toBe(false);
  });
});

describe("clusterArticles", () => {
  it("forme un groupe par événement", () => {
    const items = [
      { title: "Wildfire forces evacuations near Athens", publishedAt: t0, lat: 38.0, lon: 23.7 },
      { title: "Election results announced in Brazil", publishedAt: t0 },
      { title: "Athens wildfire forces thousands of evacuations", publishedAt: plus(1), lat: 38.1, lon: 23.8 },
      { title: "Brazil election results announced", publishedAt: plus(2) },
      { title: "Central bank raises interest rates", publishedAt: plus(1) },
    ];
    const clusters = clusterArticles(items);
    expect(clusters).toHaveLength(3);
    expect(clusters.map((c) => c.length).sort()).toEqual([1, 2, 2]);
  });
});

describe("findExisting", () => {
  it("retrouve un événement déjà en base", () => {
    const existing = [{ id: "e1", rawTitle: "Wildfire forces evacuations near Athens", lat: 38, lon: 23.7, occurredAt: t0 }];
    const hit = findExisting([{ title: "Athens wildfire forces evacuations", publishedAt: plus(3), lat: 38.05, lon: 23.75 }], existing);
    expect(hit?.id).toBe("e1");
  });
});
