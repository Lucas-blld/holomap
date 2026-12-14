/** Article brut tel que renvoyé par une source, avant traitement. */
export interface RawArticle {
  /** Nom affiché de la source (ex. « BBC World »). */
  sourceName: string;
  /** Identifiant technique de la source (gdelt, rss, newsapi…). */
  sourceId: string;
  url: string;
  title: string;
  /** Chapeau / résumé court fourni par le flux (jamais le texte intégral). */
  description?: string;
  publishedAt: string;
  lat?: number;
  lon?: number;
  /** Nom de lieu fourni par la source, s'il existe. */
  placeHint?: string;
  /** Vidéo trouvée dans le flux (media:content / enclosure). */
  videoUrl?: string;
  /** Indicateur d'importance propre à la source (ex. nombre de mentions GDELT). */
  mentions?: number;
  /** Échelle de Goldstein GDELT (-10 = très déstabilisant). */
  goldstein?: number;
}

/**
 * Interface commune à toutes les sources d'actualité.
 * Pour ajouter une source : implémente cette interface et ajoute-la dans `collector/sources/index.ts`.
 */
export interface NewsSource {
  readonly id: string;
  readonly name: string;
  /** Faux si la source est désactivée (clé absente, etc.). */
  enabled(): boolean;
  fetchArticles(): Promise<RawArticle[]>;
}

export type Logger = Pick<Console, "info" | "warn" | "error">;
