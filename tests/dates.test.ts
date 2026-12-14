import { describe, expect, it } from "vitest";
import { dateFromUrl, earlierDate, titleFromUrl } from "../server/collector/sources/gdelt";
import { eventTime, resolvePlace, validEventDate } from "../server/collector/enrich";
import { sameEvent } from "../server/collector/dedupe";

describe("dates GDELT", () => {
  it("lit la date dans l'URL", () => {
    expect(dateFromUrl("https://www.themoscowtimes.com/2026/12/09/fbi-director-patel-a812493")).toBe("2026-12-09T12:00:00Z");
    expect(dateFromUrl("https://www.france24.com/en/europe/20261210-kash-patel-trip")).toBe("2026-12-10T12:00:00Z");
    expect(dateFromUrl("https://voiceofvienna.org/fbi-moscow-visit-ground-report/")).toBeNull();
    expect(dateFromUrl("https://example.com/article/123456789")).toBeNull();
  });

  it("garde la date d'URL si elle précède l'indexation GDELT", () => {
    expect(earlierDate("2026-12-10T09:15:00Z", "2026-12-09T12:00:00Z")).toBe("2026-12-09T12:00:00Z");
    // même jour : l'heure d'indexation est plus précise
    expect(earlierDate("2026-12-10T09:15:00Z", "2026-12-10T12:00:00Z")).toBe("2026-12-10T09:15:00Z");
    // URL d'archive trop ancienne : ignorée
    expect(earlierDate("2026-12-10T09:15:00Z", "2026-11-01T12:00:00Z")).toBe("2026-12-10T09:15:00Z");
  });

  it("retire les identifiants collés au titre", () => {
    expect(titleFromUrl("https://www.themoscowtimes.com/2026/12/09/fbi-director-patel-traveled-to-russia-for-talks-a812493")).toBe(
      "Fbi director patel traveled to russia for talks",
    );
  });
});

describe("date de l'événement", () => {
  it("accepte un jour antérieur à la parution", () => {
    expect(validEventDate("2026-12-08", "2026-12-10T06:48:05Z")).toBe("2026-12-08");
  });
  it("refuse le jour même, le futur, le format libre et les rappels historiques", () => {
    expect(validEventDate("2026-12-10", "2026-12-10T06:48:05Z")).toBe("");
    expect(validEventDate("2026-12-11", "2026-12-10T06:48:05Z")).toBe("");
    expect(validEventDate("8 décembre", "2026-12-10T06:48:05Z")).toBe("");
    expect(validEventDate("2013-05-01", "2026-12-10T06:48:05Z")).toBe("");
  });
  it("date l'événement au jour établi, sinon à la première parution", () => {
    expect(eventTime("2026-12-10T06:48:05Z", "2026-12-08")).toBe("2026-12-08T12:00:00.000Z");
    expect(eventTime("2026-12-10T06:48:05Z", "")).toBe("2026-12-10T06:48:05Z");
  });
});

describe("lieu retenu", () => {
  const fbi = [{ title: "Fbi moscow visit ground report", placeHint: "Iran" }];
  it("le lieu du titre l'emporte quand le modèle recopie l'indice GDELT", () => {
    expect(resolvePlace({ place: "Iran", country: "IR", fromClaude: true }, fbi)).toEqual({ place: "Moscow", country: "" });
    expect(resolvePlace({ place: "", country: "", fromClaude: true }, fbi)).toEqual({ place: "Moscow", country: "" });
  });
  it("garde un lieu plus précis trouvé par le modèle", () => {
    const gaza = [{ title: "Strike in Gaza kills 8", placeHint: "Gaza" }];
    expect(resolvePlace({ place: "Khan Younis, Gaza", country: "PS", fromClaude: true }, gaza)).toEqual({
      place: "Khan Younis, Gaza",
      country: "PS",
    });
    expect(resolvePlace({ place: "Moscow, Russia", country: "RU", fromClaude: true }, fbi)).toEqual({
      place: "Moscow, Russia",
      country: "RU",
    });
  });
});

describe("titres réécrits par l'IA", () => {
  const damas = { lat: 33.5, lon: 36.3 };
  it("deux mots communs ne suffisent pas à fusionner deux titres courts", () => {
    const a = { title: "La difficile reconstruction de la Syrie", publishedAt: "2026-12-09T10:00:00Z", ...damas, aiTitle: true };
    const b = { title: "La Syrie, deux ans après la chute d'Assad", publishedAt: "2026-12-09T11:00:00Z", ...damas, aiTitle: true };
    expect(sameEvent(a, b, true)).toBe(false);
  });
});

describe("regroupement sur plusieurs jours", () => {
  const moscow = { lat: 55.75, lon: 37.62 };
  it("réunit le même fait repris le lendemain au même endroit", () => {
    expect(
      sameEvent(
        { title: "Kash Patel makes unannounced Moscow trip, first by an FBI director since 2013", publishedAt: "2026-12-09T22:38:09Z", ...moscow },
        { title: "Kash Patel made unannounced trip to Moscow, the first by an FBI director since 2013", publishedAt: "2026-12-10T09:20:07Z", ...moscow },
      ),
    ).toBe(true);
  });
  it("ne réunit pas des titres seulement voisins à plus de 6 h d'écart", () => {
    expect(
      sameEvent(
        { title: "Explosion in Moscow metro station", publishedAt: "2026-12-09T08:00:00Z", ...moscow },
        { title: "Moscow metro station reopens after inspection", publishedAt: "2026-12-10T09:00:00Z", ...moscow },
      ),
    ).toBe(false);
  });
});
