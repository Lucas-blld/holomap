import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { NewsSource, RawArticle, Logger } from "../types";
import { parseFeed } from "../rssParser";
import { fetchOk, withRetry } from "../retry";
import { HTTP_UA } from "./http";

const FeedsFile = z.object({
  feeds: z.array(z.object({ name: z.string(), url: z.string().url(), enabled: z.boolean().default(true) })),
});

export type FeedConfig = z.infer<typeof FeedsFile>["feeds"][number];

export function loadFeeds(configDir: string): FeedConfig[] {
  const raw = JSON.parse(fs.readFileSync(path.join(configDir, "feeds.json"), "utf8")) as unknown;
  return FeedsFile.parse(raw).feeds.filter((f) => f.enabled);
}

/** Flux RSS/Atom de médias internationaux (liste dans config/feeds.json). */
export class RssSource implements NewsSource {
  readonly id = "rss";
  readonly name = "Flux RSS";
  /** Erreurs par flux de la dernière collecte (un flux en panne n'arrête pas les autres). */
  lastErrors: string[] = [];

  constructor(
    private readonly configDir: string,
    private readonly log: Logger,
  ) {}

  enabled(): boolean {
    return true;
  }

  async fetchArticles(): Promise<RawArticle[]> {
    const feeds = loadFeeds(this.configDir);
    this.lastErrors = [];
    const results = await Promise.allSettled(
      feeds.map((f) =>
        withRetry(
          async () => {
            const res = await fetchOk(f.url, { headers: { "User-Agent": HTTP_UA, Accept: "application/rss+xml, application/xml, text/xml" } });
            return parseFeed(await res.text(), f.name);
          },
          { label: `RSS ${f.name}` },
        ),
      ),
    );
    const out: RawArticle[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") out.push(...r.value);
      else {
        const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
        this.lastErrors.push(msg);
        this.log.warn(`[rss] ${feeds[i]!.name} indisponible : ${msg}`);
      }
    });
    if (!out.length && this.lastErrors.length) throw new Error(`Tous les flux RSS ont échoué (${this.lastErrors.length})`);
    return out;
  }
}
