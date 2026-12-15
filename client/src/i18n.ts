import type { Category, NewsEvent, Severity } from "../../shared/types";

/**
 * Langue de l'interface : français par défaut, anglais au choix (bouton FR / EN de l'en-tête).
 * Le choix est mémorisé dans le navigateur. Les textes sont écrits par paires : tr("français", "English").
 */
export type Lang = "fr" | "en";
const KEY = "holomap.lang";

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "fr" || saved === "en") return saved;
  } catch {
    /* stockage indisponible */
  }
  return "fr";
}

export let lang: Lang = initial();
/** Locale des formats de date et de nombre. */
export let locale = lang === "en" ? "en-GB" : "fr-FR";

const listeners = new Set<() => void>();
export function onLangChange(fn: () => void): void {
  listeners.add(fn);
}

export function setLang(l: Lang): void {
  if (l === lang) return;
  lang = l;
  locale = l === "en" ? "en-GB" : "fr-FR";
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* ignoré */
  }
  applyStatic();
  listeners.forEach((fn) => fn());
}

export const tr = (fr: string, en: string): string => (lang === "en" ? en : fr);

export const CATEGORY_LABELS_I18N: Record<Category, [string, string]> = {
  conflit: ["Conflit", "Conflict"],
  politique: ["Politique", "Politics"],
  economie: ["Économie", "Economy"],
  catastrophe: ["Catastrophe naturelle", "Natural disaster"],
  technologie: ["Technologie", "Technology"],
  sante: ["Santé", "Health"],
};
const SEVERITY_LABELS_I18N: Record<Severity, [string, string]> = {
  1: ["Information", "Information"],
  2: ["Information", "Information"],
  3: ["Notable", "Notable"],
  4: ["Important", "Important"],
  5: ["Critique", "Critical"],
};
export const categoryLabel = (c: Category): string => tr(...CATEGORY_LABELS_I18N[c]);
export const severityLabel = (s: Severity): string => tr(...SEVERITY_LABELS_I18N[s]);

/** Titre et résumé dans la langue choisie ; en anglais, le français sert tant que la traduction manque. */
export const evTitle = (ev: NewsEvent): string => (lang === "en" && ev.titleEn ? ev.titleEn : ev.title);
export const evSummary = (ev: NewsEvent): string => (lang === "en" && ev.summaryEn ? ev.summaryEn : ev.summary);

/**
 * Textes fixes de index.html : chaque élément traduisible porte data-en (texte), data-en-title,
 * data-en-aria-label ou data-en-content ; le français d'origine est gardé dans data-fr*.
 */
const ATTRS = ["title", "aria-label", "content"] as const;
export function applyStatic(root: ParentNode = document): void {
  document.documentElement.lang = lang;
  for (const node of root.querySelectorAll<HTMLElement>("[data-en]")) {
    if (node.dataset.fr === undefined) node.dataset.fr = node.textContent ?? "";
    node.textContent = lang === "en" ? node.dataset.en! : node.dataset.fr;
  }
  for (const a of ATTRS) {
    const enKey = `data-en-${a}`;
    const frKey = `data-fr-${a}`;
    for (const node of root.querySelectorAll<HTMLElement>(`[${enKey}]`)) {
      if (!node.hasAttribute(frKey)) node.setAttribute(frKey, node.getAttribute(a) ?? "");
      node.setAttribute(a, lang === "en" ? node.getAttribute(enKey)! : node.getAttribute(frKey)!);
    }
  }
}
