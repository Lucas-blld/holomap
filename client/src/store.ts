import { CATEGORIES, type Category, type FocusRegion, type NewsEvent } from "../../shared/types";
import type { MarkerItem } from "./globe/markers";

export type Period = 1 | 24 | 168;

const H = 3600000;

/**
 * Opacité d'un marqueur selon son âge : plein jusqu'à 24 h, s'estompe jusqu'à 72 h,
 * puis disparaît (sauf si la période « 7 j » est demandée explicitement).
 */
export function ageAlpha(ageMs: number, period: Period): number {
  const h = ageMs / H;
  if (h <= 24) return 1;
  if (h <= 72) return 1 - ((h - 24) / 48) * 0.75;
  return period === 168 ? 0.18 : 0;
}

export class EventStore {
  private events = new Map<string, NewsEvent>();
  categories = new Set<Category>(CATEGORIES);
  period: Period = 24;
  /** Événement toujours affiché (fiche ouverte), même filtré. */
  pinnedId: string | null = null;
  /** Zone affichée seule (bouton de la région suivie), ou null pour le monde entier. */
  region: FocusRegion["bbox"] | null = null;
  /** Pays affiché seul (code ISO à 2 lettres), ou null pour tous les pays. */
  country: string | null = null;
  /**
   * Pays d'un événement : celui de la carte sous son point (main.ts le branche sur le globe),
   * à défaut le code fourni par la collecte.
   */
  countryOf: (ev: NewsEvent) => string = (ev) => ev.country;
  private listeners: (() => void)[] = [];

  subscribe(fn: () => void): void {
    this.listeners.push(fn);
  }

  private emit(): void {
    this.listeners.forEach((f) => f());
  }

  replaceAll(list: NewsEvent[]): void {
    this.events.clear();
    list.forEach((e) => this.events.set(e.id, e));
    this.emit();
  }

  upsert(ev: NewsEvent): void {
    this.events.set(ev.id, ev);
    this.emit();
  }

  get(id: string): NewsEvent | undefined {
    return this.events.get(id);
  }

  setPeriod(p: Period): void {
    this.period = p;
    this.emit();
  }

  toggleCategory(c: Category): void {
    if (this.categories.has(c)) this.categories.delete(c);
    else this.categories.add(c);
    this.emit();
  }

  setPinned(id: string | null): void {
    this.pinnedId = id;
    this.emit();
  }

  setRegion(bbox: FocusRegion["bbox"] | null): void {
    this.region = bbox;
    this.emit();
  }

  setCountry(code: string | null): void {
    this.country = code;
    this.emit();
  }

  private inCountry(ev: NewsEvent): boolean {
    return !this.country || this.countryOf(ev) === this.country;
  }

  /** Nombre d'événements par pays sur la période choisie (catégories et région comprises, pas le filtre pays). */
  countByCountry(now = Date.now()): Map<string, number> {
    const out = new Map<string, number>();
    for (const ev of this.events.values()) {
      if (!this.categories.has(ev.category) || !this.inRegion(ev)) continue;
      const age = now - new Date(ev.occurredAt).getTime();
      if (age > this.period * H || ageAlpha(age, this.period) <= 0) continue;
      const c = this.countryOf(ev);
      if (c) out.set(c, (out.get(c) ?? 0) + 1);
    }
    return out;
  }

  private inRegion(ev: NewsEvent): boolean {
    const b = this.region;
    return !b || (ev.lat >= b.minLat && ev.lat <= b.maxLat && ev.lon >= b.minLon && ev.lon <= b.maxLon);
  }

  /** Nombre d'événements qu'afficherait une période (catégories et région actives comprises). */
  countFor(period: Period, now = Date.now()): number {
    let n = 0;
    for (const ev of this.events.values()) {
      if (!this.categories.has(ev.category) || !this.inRegion(ev) || !this.inCountry(ev)) continue;
      const age = now - new Date(ev.occurredAt).getTime();
      if (age <= period * H && ageAlpha(age, period) > 0) n++;
    }
    return n;
  }

  visible(now = Date.now()): MarkerItem[] {
    const items: MarkerItem[] = [];
    for (const ev of this.events.values()) {
      const pinned = ev.id === this.pinnedId;
      const age = now - new Date(ev.occurredAt).getTime();
      if (!pinned) {
        if (!this.categories.has(ev.category) || !this.inRegion(ev) || !this.inCountry(ev)) continue;
        if (age > this.period * H) continue;
      }
      const alpha = pinned ? 1 : ageAlpha(age, this.period);
      if (alpha <= 0) continue;
      items.push({ event: ev, alpha });
    }
    // Les plus graves en dernier : dessinés au-dessus.
    return items.sort((a, b) => a.event.severity - b.event.severity);
  }
}
