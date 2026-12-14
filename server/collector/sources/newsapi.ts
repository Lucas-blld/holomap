import type { NewsSource, RawArticle } from "../types";
import { fetchOk, withRetry } from "../retry";
import { teaser } from "../rssParser";
import { HTTP_UA } from "./http";

/** NewsAPI (optionnelle) : active seulement si NEWSAPI_KEY est renseignée. */
export class NewsApiSource implements NewsSource {
  readonly id = "newsapi";
  readonly name = "NewsAPI";
  constructor(private readonly key: string) {}

  enabled(): boolean {
    return this.key.length > 0;
  }

  async fetchArticles(): Promise<RawArticle[]> {
    const res = await withRetry(
      () =>
        fetchOk("https://newsapi.org/v2/top-headlines?language=en&pageSize=60", {
          headers: { "X-Api-Key": this.key, "User-Agent": HTTP_UA },
        }),
      { label: "NewsAPI" },
    );
    const body = (await res.json()) as {
      status: string;
      message?: string;
      articles?: { source: { name: string }; title: string; description: string | null; url: string; publishedAt: string }[];
    };
    if (body.status !== "ok") throw new Error(`NewsAPI : ${body.message ?? body.status}`);
    return (body.articles ?? [])
      .filter((a) => a.title && a.url && a.title !== "[Removed]")
      .map((a) => ({
        sourceName: `${a.source.name} (via NewsAPI)`,
        sourceId: this.id,
        url: a.url,
        // NewsAPI ajoute « - Nom du média » à la fin des titres.
        title: a.title.replace(/\s+-\s+[^-]+$/, ""),
        description: a.description ? teaser(a.description) : undefined,
        publishedAt: new Date(a.publishedAt).toISOString(),
      }));
  }
}
