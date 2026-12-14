import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { EventVideo } from "../../shared/types";
import type { Logger } from "./types";
import { fetchOk } from "./retry";
import { tokens } from "./dedupe";

/**
 * Recherche de vidéos. Aucune vidéo n'est téléchargée, copiée ni rediffusée :
 * on enregistre seulement un identifiant YouTube (intégré via youtube-nocookie.com)
 * ou un lien externe vers la page de l'éditeur.
 */

const TrustedFile = z.object({
  allowUntrusted: z.boolean().default(false),
  priority: z
    .object({ countries: z.array(z.string()).default([]), categories: z.array(z.string()).default([]) })
    .default({ countries: [], categories: [] }),
  channels: z.array(z.object({ name: z.string(), channelId: z.string().optional() })),
});
export type Trusted = z.infer<typeof TrustedFile>;

export function loadTrustedChannels(configDir: string): Trusted {
  try {
    return TrustedFile.parse(JSON.parse(fs.readFileSync(path.join(configDir, "trusted-channels.json"), "utf8")));
  } catch {
    return { allowUntrusted: false, priority: { countries: [], categories: [] }, channels: [] };
  }
}

/** Vidéo récente d'une chaîne d'information. */
export interface Upload {
  videoId: string;
  title: string;
  channel: string;
  publishedAt: string;
}

// Mots trop courants dans les titres de vidéos pour aider à l'association.
const VIDEO_STOP = new Set(
  "news live video update updates latest breaking full episode watch today world report reports dec december janvier decembre " +
    "explained analysis exclusive inside what why how who just first day week year years million people".split(" "),
);

/** Mots significatifs, au singulier approximatif (« strikes » → « strike », « houthis » → « houthi »). */
export function videoTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of tokens(text)) {
    if (VIDEO_STOP.has(t) || /^\d+$/.test(t)) continue;
    out.add(t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);
  }
  return out;
}

const HOUR = 3600_000;

/** Titre de vidéo sans hashtags ni nom de chaîne (« … • FRANCE 24 English », « … | DW News »). */
function cleanVideoTitle(title: string, channel: string): Set<string> {
  const vt = videoTokens(title.replace(/#\S+/g, " "));
  for (const t of videoTokens(channel)) vt.delete(t);
  return vt;
}

/**
 * Associe les vidéos récentes des chaînes aux événements.
 * Chaque mot pèse selon sa rareté parmi les titres de vidéos : « Taganrog » ou « Kingdom Tower »
 * comptent beaucoup, « strike » ou « hit » peu. Conditions, pour l'un des titres de l'événement :
 * - au moins 3 mots en commun, dont 2 qui ne désignent pas le lieu ;
 * - ces mots portent au moins 45 % du poids du titre de la vidéo ;
 * - vidéo publiée entre 24 h avant et 48 h après l'événement.
 */
export class UploadMatcher {
  private readonly vids: { u: Upload; t: number; tokens: Set<string>; weight: number }[];
  private readonly idf = new Map<string, number>();

  constructor(uploads: Upload[]) {
    const toks = uploads.map((u) => cleanVideoTitle(u.title, u.channel));
    const df = new Map<string, number>();
    for (const s of toks) for (const t of s) df.set(t, (df.get(t) ?? 0) + 1);
    const n = uploads.length;
    for (const [t, d] of df) this.idf.set(t, Math.log((n + 1) / (d + 1)) + 1);
    this.vids = uploads
      .map((u, i) => {
        const tokens = toks[i]!;
        return { u, t: new Date(u.publishedAt).getTime(), tokens, weight: this.sum(tokens) };
      })
      .filter((v) => v.tokens.size >= 3);
  }

  private sum(ts: Iterable<string>): number {
    let s = 0;
    for (const t of ts) s += this.idf.get(t) ?? 1;
    return s;
  }

  /** minCoverage : 0.45 par défaut, un peu moins pour les régions suivies de près. */
  match(ev: { titles: string[]; place: string; occurredAt: string }, minCoverage = 0.45): Upload | null {
    const t0 = new Date(ev.occurredAt).getTime();
    const evTokens = ev.titles.map((t) => videoTokens(t));
    const placeTokens = videoTokens(ev.place);
    let best: Upload | null = null;
    let bestScore = 0;
    for (const v of this.vids) {
      const dt = v.t - t0;
      if (!(dt >= -24 * HOUR && dt <= 48 * HOUR)) continue;
      for (const et of evTokens) {
        const shared: string[] = [];
        let topical = 0;
        for (const t of v.tokens) {
          if (!et.has(t)) continue;
          shared.push(t);
          if (!placeTokens.has(t)) topical++;
        }
        if (shared.length < 3 || topical < 2) continue;
        const coverage = this.sum(shared) / v.weight;
        if (coverage >= minCoverage && coverage > bestScore) {
          best = v.u;
          bestScore = coverage;
        }
      }
    }
    return best;
  }
}

/** Extrait l'identifiant d'une URL YouTube (watch, youtu.be, embed, shorts). */
export function youtubeIdFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    let id: string | null = null;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0] ?? null;
    else if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      if (u.pathname === "/watch") id = u.searchParams.get("v");
      else {
        const m = /^\/(?:embed|shorts|v|live)\/([^/?#]+)/.exec(u.pathname);
        id = m?.[1] ?? null;
      }
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export class VideoFinder {
  searches = 0;
  private trusted: Trusted;

  /** @param focusCountries pays de config/focus.json, s'ils ne sont pas donnés dans trusted-channels.json */
  constructor(
    private readonly youtubeKey: string,
    configDir: string,
    private readonly log: Logger,
    focusCountries: string[] = [],
  ) {
    this.trusted = loadTrustedChannels(configDir);
    if (!this.trusted.priority.countries.length) this.trusted.priority.countries = focusCountries;
  }

  get youtubeEnabled(): boolean {
    return this.youtubeKey.length > 0;
  }

  /** Événement prioritaire (pays et catégorie suivis de près) : cherché dès la gravité 2. */
  isPriority(ev: { country: string; category: string }): boolean {
    const p = this.trusted.priority;
    return p.countries.includes(ev.country.toUpperCase()) && (!p.categories.length || p.categories.includes(ev.category));
  }

  /**
   * Dernières vidéos de chaque chaîne (playlist « uploads », 1 unité de quota par chaîne,
   * contre 100 pour une recherche). Seules les vidéos publiques et intégrables sont gardées.
   */
  async recentUploads(perChannel = 25): Promise<Upload[]> {
    if (!this.youtubeEnabled) return [];
    const all: Upload[] = [];
    for (const c of this.trusted.channels) {
      if (!c.channelId?.startsWith("UC")) continue;
      const items = await this.safe(`chaîne ${c.name}`, async () => {
        const q = new URLSearchParams({ part: "snippet", playlistId: `UU${c.channelId!.slice(2)}`, maxResults: String(perChannel), key: this.youtubeKey });
        const res = await fetchOk(`https://www.googleapis.com/youtube/v3/playlistItems?${q}`);
        const body = (await res.json()) as {
          items?: { snippet: { title: string; channelTitle: string; publishedAt: string; resourceId: { videoId?: string } } }[];
        };
        return body.items ?? [];
      });
      for (const it of items ?? []) {
        const id = it.snippet.resourceId.videoId;
        if (id) all.push({ videoId: id, title: it.snippet.title, channel: it.snippet.channelTitle || c.name, publishedAt: it.snippet.publishedAt });
      }
    }
    return all;
  }

  /** Garde les vidéos réellement intégrables (par paquets de 50, 1 unité chacun). */
  async keepEmbeddable(uploads: Upload[]): Promise<Upload[]> {
    const ok = new Set<string>();
    for (let i = 0; i < uploads.length; i += 50) {
      const ids = uploads.slice(i, i + 50).map((u) => u.videoId);
      const d = await this.safe("vérification des vidéos", () => this.details(ids));
      for (const [id, v] of d ?? []) if (v.embeddable) ok.add(id);
    }
    return uploads.filter((u) => ok.has(u.videoId));
  }

  /** Vérifie qu'une vidéo YouTube existe et est intégrable (status.embeddable). */
  private async details(ids: string[]): Promise<Map<string, { title: string; channel: string; channelId: string; embeddable: boolean }>> {
    const map = new Map<string, { title: string; channel: string; channelId: string; embeddable: boolean }>();
    if (!ids.length || !this.youtubeEnabled) return map;
    const q = new URLSearchParams({ part: "status,snippet", id: ids.join(","), key: this.youtubeKey });
    const res = await fetchOk(`https://www.googleapis.com/youtube/v3/videos?${q}`);
    const body = (await res.json()) as {
      items?: { id: string; status?: { embeddable?: boolean; privacyStatus?: string }; snippet?: { title: string; channelTitle: string; channelId: string } }[];
    };
    for (const it of body.items ?? []) {
      map.set(it.id, {
        title: it.snippet?.title ?? "",
        channel: it.snippet?.channelTitle ?? "",
        channelId: it.snippet?.channelId ?? "",
        embeddable: it.status?.embeddable === true && it.status?.privacyStatus === "public",
      });
    }
    return map;
  }

  /** Vidéo trouvée dans le flux RSS (prioritaire). */
  async fromFeed(videoUrl: string, sourceName: string): Promise<EventVideo | null> {
    const id = youtubeIdFromUrl(videoUrl);
    if (id) {
      if (!this.youtubeEnabled) return null; // impossible de vérifier status.embeddable sans clé
      const d = (await this.details([id])).get(id);
      return d?.embeddable ? { youtubeId: id, title: d.title, channel: d.channel } : null;
    }
    // Vidéo hébergée par l'éditeur : simple lien, jamais intégrée ni copiée.
    if (/^https?:\/\//.test(videoUrl)) return { externalUrl: videoUrl, title: "Vidéo de l'éditeur", channel: sourceName };
    return null;
  }

  /** Recherche YouTube Data v3 sur titre + lieu, 48 dernières heures, chaînes reconnues en priorité. */
  async search(query: string, sinceIso: string): Promise<EventVideo | null> {
    if (!this.youtubeEnabled) return null;
    this.searches++;
    const q = new URLSearchParams({
      part: "snippet",
      type: "video",
      q: query,
      publishedAfter: sinceIso,
      order: "relevance",
      maxResults: "15",
      videoEmbeddable: "true",
      relevanceLanguage: "en",
      // « strict » écarte les reportages sur des drames (morts, attentats) : on garde le filtrage normal.
      safeSearch: "moderate",
      key: this.youtubeKey,
    });
    const res = await fetchOk(`https://www.googleapis.com/youtube/v3/search?${q}`);
    const body = (await res.json()) as { items?: { id: { videoId?: string }; snippet: { channelId: string; channelTitle: string; title: string } }[] };
    const items = (body.items ?? []).filter((i) => i.id.videoId);
    const isTrusted = (channelId: string, channelTitle: string): boolean =>
      this.trusted.channels.some((c) => (c.channelId && c.channelId === channelId) || norm(c.name) === norm(channelTitle));
    const ranked = [
      ...items.filter((i) => isTrusted(i.snippet.channelId, i.snippet.channelTitle)),
      ...(this.trusted.allowUntrusted ? items.filter((i) => !isTrusted(i.snippet.channelId, i.snippet.channelTitle)) : []),
    ];
    if (!ranked.length) return null;
    const details = await this.details(ranked.slice(0, 5).map((i) => i.id.videoId!));
    for (const i of ranked.slice(0, 5)) {
      const d = details.get(i.id.videoId!);
      if (d?.embeddable) return { youtubeId: i.id.videoId!, title: d.title, channel: d.channel };
    }
    return null;
  }

  safe = async <T>(label: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      this.log.warn(`[video] ${label} : ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
}
