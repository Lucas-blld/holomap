import { CATEGORY_LABELS, SEVERITY_LABELS, type NewsEvent } from "../../shared/types";
import { SEVERITY_COLORS } from "./globe/markers";

const timeFmt = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dateTimeFmt = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function relative(iso: string, now = Date.now()): string {
  const min = Math.round((now - new Date(iso).getTime()) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return `il y a ${d} j`;
}

export function clock(iso: string): string {
  const d = new Date(iso);
  return Date.now() - d.getTime() < 86400000 ? timeFmt.format(d) : dateTimeFmt.format(d);
}

export function placeLabel(ev: NewsEvent): string {
  return ev.country && !ev.place.includes(ev.country) ? `${ev.place} (${ev.country})` : ev.place;
}

export const sevColor = (ev: NewsEvent): string => SEVERITY_COLORS[ev.severity];
export const sevLabel = (ev: NewsEvent): string => `${SEVERITY_LABELS[ev.severity]} · ${ev.severity}/5`;
export const catLabel = (ev: NewsEvent): string => CATEGORY_LABELS[ev.category];

/** Crée un élément avec texte (jamais d'innerHTML pour du contenu externe). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Élément #${id} introuvable`);
  return e;
}
