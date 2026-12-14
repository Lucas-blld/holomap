import { fold } from "./severity";

const STOP = new Set(
  (
    "the a an of in on at to for and or but with from by as is are was were be been has have had it its this that these those " +
    "after over into about amid says said new says will would could than more most up out not no his her their they he she we you " +
    "le la les un une des du de et ou en au aux pour par sur dans avec sans est sont a ete qui que quoi ce cette ces son sa ses leur leurs " +
    "apres selon contre entre plus moins"
  ).split(" "),
);

export function tokens(title: string): Set<string> {
  return new Set(
    fold(title)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2 && !STOP.has(t)),
  );
}

/** Similarité de Jaccard entre deux titres (0 à 1). */
export function titleSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface DedupeItem {
  title: string;
  publishedAt: string;
  lat?: number;
  lon?: number;
  /** Titre réécrit par l'IA (court, souvent générique) : comparé strictement. */
  aiTitle?: boolean;
}

export const DEDUPE_WINDOW_MS = 6 * 3600_000;
/** Fenêtre élargie pour des titres très proches au même endroit : la couverture d'un fait s'étale sur un ou deux jours. */
export const DEDUPE_LONG_WINDOW_MS = 48 * 3600_000;
export const STRONG_SIMILARITY = 0.5;
export const WEAK_SIMILARITY = 0.3;
/** Au-delà de 6 h d'écart : « explosion dans le métro » et « le métro rouvre » (0,5) ne doivent pas fusionner. */
export const LONG_WINDOW_SIMILARITY = 0.65;
export const NEAR_KM = 300;

/**
 * Deux articles décrivent-ils le même événement ?
 * - fenêtre de 6 h ;
 * - titres très proches, ou assez proches ET lieux à moins de 300 km ;
 * - jusqu'à 48 h si les titres sont très proches ET les lieux à moins de 300 km
 *   (le même fait repris le lendemain par d'autres médias) ;
 * - deux lieux connus et très éloignés (> 1500 km) : jamais le même événement.
 */
export function sameEvent(a: DedupeItem, b: DedupeItem, strict = false): boolean {
  const dt = Math.abs(new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime());
  if (!(dt <= DEDUPE_LONG_WINDOW_MS)) return false;
  const sim = titleSimilarity(a.title, b.title);
  const geo = a.lat !== undefined && a.lon !== undefined && b.lat !== undefined && b.lon !== undefined;
  const d = geo ? haversineKm(a.lat!, a.lon!, b.lat!, b.lon!) : undefined;
  if (d !== undefined && d > 1500) return false;
  if (dt > DEDUPE_WINDOW_MS) return d !== undefined && d <= NEAR_KM && sim >= LONG_WINDOW_SIMILARITY;
  // `strict` : titres courts réécrits par l'IA, où deux mots communs (« Syrie », « Assad ») suffiraient à atteindre 0,3.
  if (!strict && d !== undefined && d <= NEAR_KM && sim >= WEAK_SIMILARITY) return true;
  return sim >= STRONG_SIMILARITY;
}

/** Regroupe les articles qui parlent du même événement (regroupement glouton). */
export function clusterArticles<T extends DedupeItem>(items: T[]): T[][] {
  const clusters: T[][] = [];
  for (const it of items) {
    const target = clusters.find((c) => c.some((m) => sameEvent(m, it)));
    if (target) target.push(it);
    else clusters.push([it]);
  }
  return clusters;
}

/**
 * Cherche un événement existant correspondant à un groupe d'articles.
 * `title` (titre réécrit en français par l'IA) permet de rapprocher deux groupes
 * dont les articles d'origine sont dans des langues différentes.
 */
export function findExisting<E extends { id: string; rawTitle: string; title?: string; lat: number; lon: number; occurredAt: string }>(
  cluster: DedupeItem[],
  existing: E[],
): E | null {
  for (const e of existing) {
    const raw: DedupeItem = { title: e.rawTitle, publishedAt: e.occurredAt, lat: e.lat, lon: e.lon };
    const refs = e.title && e.title !== e.rawTitle ? [raw, { ...raw, title: e.title, aiTitle: true }] : [raw];
    // Dès qu'un titre réécrit par l'IA entre dans la comparaison, elle devient stricte.
    if (cluster.some((a) => refs.some((ref) => sameEvent(a, ref, Boolean(a.aiTitle || ref.aiTitle))))) return e;
  }
  return null;
}
