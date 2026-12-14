import type { FocusRegion, GprData, HealthInfo, NewsEvent, StreamMessage, UcdpData } from "../../shared/types";

/**
 * Site statique (GitHub Pages) : pas de serveur, les données sont des fichiers JSON publiés
 * à chaque collecte horaire par GitHub Actions (scripts/export-static.ts).
 */
export const STATIC_SITE = import.meta.env.VITE_STATIC_DATA === "1";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), cache: STATIC_SITE ? "no-store" : "default" });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Fichier de données du site statique ; le paramètre évite les copies périmées des caches intermédiaires. */
const dataFile = (name: string): string => `data/${name}.json?t=${Math.floor(Date.now() / 60000)}`;

async function staticEvents(hours: number): Promise<NewsEvent[]> {
  const all = await getJson<NewsEvent[]>(dataFile("events"));
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  return all.filter((e) => e.occurredAt >= since);
}

export const api = {
  events: (hours: number): Promise<NewsEvent[]> =>
    STATIC_SITE ? staticEvents(hours) : getJson(`/api/events?hours=${hours}`),
  event: async (id: string): Promise<NewsEvent> => {
    if (!STATIC_SITE) return getJson(`/api/events/${encodeURIComponent(id)}`);
    const ev = (await getJson<NewsEvent[]>(dataFile("events"))).find((e) => e.id === id);
    if (!ev) throw new Error("Événement introuvable");
    return ev;
  },
  alerts: (): Promise<NewsEvent[]> => getJson(STATIC_SITE ? dataFile("alerts") : `/api/alerts?limit=50`),
  health: (): Promise<HealthInfo> => getJson(STATIC_SITE ? dataFile("health") : `/api/health`),
  gpr: (): Promise<GprData | null> => getJson(STATIC_SITE ? dataFile("gpr") : `/api/gpr`),
  ucdp: (): Promise<UcdpData | null> => getJson(STATIC_SITE ? dataFile("ucdp") : `/api/ucdp`),
  focus: (): Promise<FocusRegion | null> => getJson(STATIC_SITE ? dataFile("focus") : `/api/focus`),
};

export interface StreamHandlers {
  onMessage: (msg: StreamMessage) => void;
  onStatus: (connected: boolean) => void;
}

/** Flux SSE ; EventSource se reconnecte tout seul. Sur le site statique, pas de flux : rien à ouvrir. */
export function connectStream(h: StreamHandlers): { close(): void } {
  if (STATIC_SITE) return { close: () => undefined };
  const es = new EventSource("/api/stream");
  es.onopen = () => h.onStatus(true);
  es.onerror = () => h.onStatus(false);
  const handle = (e: MessageEvent<string>): void => {
    try {
      h.onMessage(JSON.parse(e.data) as StreamMessage);
    } catch (err) {
      console.warn("Message SSE illisible", err);
    }
  };
  es.addEventListener("event", handle);
  es.addEventListener("alert", handle);
  es.addEventListener("health", handle);
  return es;
}
