import type { NewsEvent } from "../../shared/types";
import { SEVERITY_COLORS } from "./globe/markers";
import { categoryLabel, lang, locale, severityLabel, tr } from "./i18n";

const timeFmt = (): Intl.DateTimeFormat => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const dateTimeFmt = (): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function relative(iso: string, now = Date.now()): string {
  const min = Math.round((now - new Date(iso).getTime()) / 60000);
  if (min < 1) return tr("à l'instant", "just now");
  if (min < 60) return tr(`il y a ${min} min`, `${min} min ago`);
  const h = Math.floor(min / 60);
  if (h < 24) return tr(`il y a ${h} h`, `${h} h ago`);
  const d = Math.floor(h / 24);
  return tr(`il y a ${d} j`, `${d} d ago`);
}

export function clock(iso: string): string {
  const d = new Date(iso);
  return Date.now() - d.getTime() < 86400000 ? timeFmt().format(d) : dateTimeFmt().format(d);
}

export function placeLabel(ev: NewsEvent): string {
  const place = ev.place === "Lieu indéterminé" && lang === "en" ? "Unknown location" : ev.place;
  return ev.country && !place.includes(ev.country) ? `${place} (${ev.country})` : place;
}

export const sevColor = (ev: NewsEvent): string => SEVERITY_COLORS[ev.severity];
export const sevLabel = (ev: NewsEvent): string => `${severityLabel(ev.severity)} · ${ev.severity}/5`;
export const catLabel = (ev: NewsEvent): string => categoryLabel(ev.category);

/** Crée un élément avec texte (jamais d'innerHTML pour du contenu externe). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Element #${id} not found`);
  return e;
}
