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
  /** Titre et résumé en anglais (bouton FR / EN) ; absents pour les événements antérieurs à la traduction. */
  titleEn?: string;
  summaryEn?: string;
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
  /** Nom en anglais (bouton FR / EN). */
  nameEn?: string;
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

/**
 * Indice de risque géopolitique (GPR) de Caldara et Iacoviello : part des articles de 10 grands
 * journaux qui traitent de tensions géopolitiques. Source : matteoiacoviello.com/gpr.htm (licence CC BY).
 */
export interface GprDay {
  /** AAAA-MM-JJ */
  date: string;
  /** Indice du jour (moyenne 1985-2019 = 100). */
  gpr: number;
  /** Sous-indices : menaces (guerre, nucléaire, terrorisme…) et actes (guerre déclenchée, escalade, attentats). */
  threat: number;
  act: number;
  /** Moyennes mobiles sur 7 et 30 jours. */
  ma7: number;
  ma30: number;
}

export interface GprCountry {
  /** Dernier mois publié, AAAA-MM. */
  month: string;
  /** Part des articles (%) qui portent sur un risque géopolitique et citent le pays, ce mois-là. */
  share: number;
  /** Moyenne de cette part sur 1985-2019, pour comparer. */
  avg: number;
  /** 24 derniers mois, du plus ancien au plus récent. */
  recent: number[];
}

export interface GprData {
  fetchedAt: string;
  /** 365 derniers jours, du plus ancien au plus récent. */
  daily: GprDay[];
  /** Indices mensuels par pays, clé = code ISO à 2 lettres (44 pays). */
  countries: Record<string, GprCountry>;
}

/**
 * Violence armée réellement constatée (UCDP Candidate, université d'Uppsala) : affrontements et morts
 * vérifiés, publiés chaque mois avec environ 6 semaines de retard. Source : ucdp.uu.se (licence CC BY).
 */
export interface UcdpData {
  fetchedAt: string;
  /** Version mensuelle la plus récente, par ex. « 26.0.10 ». */
  release: string;
  /** Mois couverts, AAAA-MM, du plus ancien au plus récent (le dernier est le mois de la version). */
  months: string[];
  /** Totaux mondiaux, alignés sur months. */
  world: { events: number[]; deaths: number[]; civilians: number[] };
  /** Par pays (code ISO à 2 lettres), alignés sur months ; seuls les pays touchés figurent. */
  countries: Record<string, { events: number[]; deaths: number[]; civilians: number[] }>;
}

export type StreamMessage =
  | { type: "event"; event: NewsEvent }
  | { type: "alert"; event: NewsEvent }
  | { type: "health"; health: HealthInfo };
