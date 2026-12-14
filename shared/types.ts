// Types partagés entre le front et le back.

export const CATEGORIES = [
  "conflit",
  "politique",
  "economie",
  "catastrophe",
  "technologie",
  "sante",
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  conflit: "Conflit",
  politique: "Politique",
  economie: "Économie",
  catastrophe: "Catastrophe naturelle",
  technologie: "Technologie",
  sante: "Santé",
};

export type Severity = 1 | 2 | 3 | 4 | 5;

export const SEVERITY_LABELS: Record<Severity, string> = {
  1: "Information",
  2: "Information",
  3: "Notable",
  4: "Important",
  5: "Critique",
};

/** Seuil de gravité à partir duquel un événement déclenche une notification. */
export const NOTIFY_THRESHOLD = 3;

export interface EventSource {
  name: string;
  url: string;
  title: string;
  publishedAt: string;
}

export interface EventVideo {
  /** Identifiant YouTube : intégré via youtube-nocookie.com. */
  youtubeId?: string;
  /** Lien externe vers une vidéo de l'éditeur (jamais téléchargée ni rediffusée). */
  externalUrl?: string;
  title: string;
  channel: string;
}

export interface NewsEvent {
  id: string;
  title: string;
  summary: string;
  category: Category;
  severity: Severity;
  lat: number;
  lon: number;
  place: string;
  country: string;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  sources: EventSource[];
  video: EventVideo | null;
  notify: boolean;
  demo: boolean;
}

/** Région suivie de près (config/focus.json), telle que l'interface en a besoin. */
export interface FocusRegion {
  name: string;
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  view: { lat: number; lon: number };
}

export interface HealthInfo {
  ok: boolean;
  lastSuccessAt: string | null;
  lastRun: {
    startedAt: string;
    finishedAt: string | null;
    ok: boolean;
    articlesRead: number;
    eventsCreated: number;
    eventsUpdated: number;
    errors: string[];
  } | null;
  sources: string[];
  features: { claude: boolean; youtube: boolean; newsapi: boolean };
}

export type StreamMessage =
  | { type: "event"; event: NewsEvent }
  | { type: "alert"; event: NewsEvent }
  | { type: "health"; health: HealthInfo };
