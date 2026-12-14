import type { Config } from "../../config";
import type { Logger, NewsSource } from "../types";
import { GdeltSource } from "./gdelt";
import { NewsApiSource } from "./newsapi";
import { RssSource } from "./rss";
import type { Focus } from "../../focus";

/**
 * Liste des sources, par ordre de priorité.
 * Pour ajouter une source : crée une classe qui implémente NewsSource, puis ajoute-la ici.
 */
export function buildSources(config: Config, log: Logger, focus: Focus | null = null): NewsSource[] {
  return [
    new GdeltSource(log, 80, focus ? { countries: focus.gdelt, slots: focus.gdeltSlots } : undefined),
    new RssSource(config.configDir, log),
    new NewsApiSource(config.newsapiKey),
  ];
}
