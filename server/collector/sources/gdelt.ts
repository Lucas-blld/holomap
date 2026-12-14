import { inflateRawSync } from "node:zlib";
import type { NewsSource, RawArticle, Logger } from "../types";
import { fetchOk, sleep, withRetry } from "../retry";
import { HTTP_UA } from "./http";

/**
 * GDELT 2.0 (gratuit, sans clé).
 * - Fichiers « Events » publiés toutes les 15 min : événements géolocalisés (lat/lon) + URL de l'article.
 * - API DOC 2.0 : titres des articles récents, pour donner un titre lisible aux URL des événements.
 * Conditions d'utilisation : usage libre avec attribution « GDELT Project » ; API DOC limitée à ~1 requête / 5 s.
 */

const LAST_UPDATE = "http://data.gdeltproject.org/gdeltv2/lastupdate.txt";
const DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc";
const DOC_QUERY =
  "(war OR attack OR earthquake OR election OR crisis OR flood OR protest OR economy OR outbreak OR killed OR storm OR president OR missile OR market) sourcelang:english";

// Colonnes du fichier export GDELT 2.0 (61 colonnes).
const COL = {
  goldstein: 30,
  numMentions: 31,
  numSources: 32,
  geoType: 51,
  geoName: 52,
  geoCountry: 53,
  lat: 56,
  lon: 57,
  dateAdded: 59,
  url: 60,
} as const;

/** Décompresse le premier fichier d'une archive ZIP (format des exports GDELT). */
export function unzipFirst(buf: Buffer): Buffer {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("ZIP invalide (EOCD absent)");
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cdOffset) !== 0x02014b50) throw new Error("ZIP invalide (répertoire central)");
  const method = buf.readUInt16LE(cdOffset + 10);
  const compSize = buf.readUInt32LE(cdOffset + 20);
  const localOffset = buf.readUInt32LE(cdOffset + 42);
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + compSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`Compression ZIP non gérée (${method})`);
}

/** Titre approximatif tiré de l'URL (dernier segment), quand l'API DOC ne le fournit pas. */
export function titleFromUrl(url: string): string | null {
  try {
    const segs = new URL(url).pathname.split("/").filter(Boolean);
    const best = segs
      .map((s) => decodeURIComponent(s).replace(/\.[a-z]{2,5}$/i, ""))
      .filter((s) => /[a-z]/i.test(s) && s.includes("-"))
      .sort((a, b) => b.length - a.length)[0];
    if (!best) return null;
    const words = best
      .split(/[-_.]+/) // « 26804954.three-cumbria… » : l'identifiant collé au titre tombe avec les autres nombres
      // Nombres, identifiants (« a812493 », hachages) : pas des mots du titre.
      .filter((w) => w && !/^\d+$/.test(w) && !/^[a-z0-9]{12,}$/i.test(w) && !/^[a-z]{0,2}\d{4,}[a-z]{0,2}$/i.test(w));
    if (words.length < 4) return null;
    const t = words.join(" ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  } catch {
    return null;
  }
}

/**
 * Date de parution lisible dans l'URL : /2026/12/09/, /2026-12-09/, 20261209 (ex. France 24, Libération).
 * Renvoie midi UTC ce jour-là, ou null si l'URL ne contient pas de date plausible.
 */
export function dateFromUrl(url: string): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m =
    /(?:^|\/)(20\d{2})[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])(?:\/|-|$)/.exec(path) ??
    /(?:^|[/_-])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[/_-]|$)/.exec(path);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T12:00:00Z`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? iso : null;
}

/** La plus ancienne des deux dates, sans jamais remonter de plus de 3 jours (URL d'archive, numéro de dossier…). */
export function earlierDate(indexed: string, fromUrl: string | null): string {
  if (!fromUrl) return indexed;
  const a = Date.parse(indexed);
  const b = Date.parse(fromUrl);
  // Même jour ou date d'URL postérieure : l'heure précise d'indexation est plus juste.
  if (!(b < a) || indexed.slice(0, 10) === fromUrl.slice(0, 10) || a - b > 3 * 86400_000) return indexed;
  return fromUrl;
}

function gdeltDate(s: string): string {
  // AAAAMMJJhhmmss → ISO
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : new Date().toISOString();
}

interface Agg {
  url: string;
  mentions: number;
  sources: number;
  goldstein: number;
  lat: number;
  lon: number;
  place: string;
  geoType: number;
  country: string;
  date: string;
}

export class GdeltSource implements NewsSource {
  readonly id = "gdelt";
  readonly name = "GDELT";
  /**
   * @param maxEvents événements gardés parmi les plus cités du monde
   * @param focus places réservées en plus aux pays suivis de près (codes FIPS de GDELT)
   */
  constructor(
    private readonly log: Logger,
    private readonly maxEvents = 80,
    private readonly focus?: { countries: string[]; slots: number },
  ) {}

  enabled(): boolean {
    return true;
  }

  private async exportUrls(): Promise<string[]> {
    const txt = await (await fetchOk(LAST_UPDATE, { headers: { "User-Agent": HTTP_UA } })).text();
    const line = txt.split("\n").find((l) => l.includes(".export.CSV.zip"));
    const url = line?.trim().split(/\s+/)[2];
    const m = url && /(\d{14})\.export\.CSV\.zip$/.exec(url);
    if (!url || !m?.[1]) throw new Error("lastupdate.txt illisible");
    // Dernière heure = 4 fichiers de 15 min.
    const t = Date.UTC(+m[1].slice(0, 4), +m[1].slice(4, 6) - 1, +m[1].slice(6, 8), +m[1].slice(8, 10), +m[1].slice(10, 12));
    return [0, 1, 2, 3].map((k) => {
      const d = new Date(t - k * 15 * 60000);
      const stamp = d.toISOString().replace(/[-:T]/g, "").slice(0, 12) + "00";
      return `http://data.gdeltproject.org/gdeltv2/${stamp}.export.CSV.zip`;
    });
  }

  private async loadEvents(): Promise<Map<string, Agg>> {
    const urls = await withRetry(() => this.exportUrls(), { label: "GDELT lastupdate" });
    const byUrl = new Map<string, Agg>();
    for (const u of urls) {
      let csv: string;
      try {
        const buf = Buffer.from(await (await withRetry(() => fetchOk(u, { headers: { "User-Agent": HTTP_UA } }), { label: "GDELT export" })).arrayBuffer());
        csv = unzipFirst(buf).toString("utf8");
      } catch (err) {
        this.log.warn(`[gdelt] ${u} ignoré : ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      for (const line of csv.split("\n")) {
        const c = line.split("\t");
        if (c.length < 61) continue;
        const lat = Number(c[COL.lat]);
        const lon = Number(c[COL.lon]);
        const url = c[COL.url]?.trim();
        if (!url || !c[COL.lat] || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const geoType = Number(c[COL.geoType]) || 0;
        const cur = byUrl.get(url);
        const mentions = Number(c[COL.numMentions]) || 0;
        const gold = Number(c[COL.goldstein]) || 0;
        // Types 3/4 (villes) plus précis que 1 (pays) ou 2/5 (régions).
        const precise = (t: number): number => (t === 3 || t === 4 ? 2 : t === 2 || t === 5 ? 1 : 0);
        if (!cur) {
          byUrl.set(url, {
            url,
            mentions,
            sources: Number(c[COL.numSources]) || 0,
            goldstein: gold,
            lat,
            lon,
            place: c[COL.geoName] ?? "",
            geoType,
            country: c[COL.geoCountry] ?? "",
            date: gdeltDate(c[COL.dateAdded] ?? ""),
          });
        } else {
          cur.mentions += mentions;
          cur.goldstein = Math.min(cur.goldstein, gold);
          if (precise(geoType) > precise(cur.geoType)) {
            Object.assign(cur, { lat, lon, place: c[COL.geoName] ?? cur.place, geoType, country: c[COL.geoCountry] ?? cur.country });
          }
        }
      }
    }
    return byUrl;
  }

  private async loadTitles(): Promise<Map<string, { title: string; domain: string; date: string }>> {
    const map = new Map<string, { title: string; domain: string; date: string }>();
    const q = new URLSearchParams({ query: DOC_QUERY, mode: "artlist", format: "json", timespan: "1h", maxrecords: "250", sort: "hybridrel" });
    try {
      await sleep(500);
      const res = await withRetry(() => fetchOk(`${DOC_API}?${q}`, { headers: { "User-Agent": HTTP_UA } }), { label: "GDELT DOC", baseMs: 5500 });
      const body = (await res.json()) as { articles?: { url: string; title: string; domain: string; seendate: string }[] };
      for (const a of body.articles ?? []) {
        map.set(a.url, { title: a.title, domain: a.domain, date: gdeltDate(a.seendate.replace(/[TZ]/g, "")) });
      }
    } catch (err) {
      this.log.warn(`[gdelt] API DOC indisponible : ${err instanceof Error ? err.message : String(err)}`);
    }
    return map;
  }

  async fetchArticles(): Promise<RawArticle[]> {
    const [events, titles] = await Promise.all([this.loadEvents(), this.loadTitles()]);
    const byMentions = [...events.values()].sort((a, b) => b.mentions - a.mentions);
    // Places réservées à la région suivie, puis les plus cités du monde entier.
    const focusSet = new Set(this.focus?.countries ?? []);
    const focusFirst = byMentions.filter((e) => focusSet.has(e.country)).slice(0, this.focus?.slots ?? 0);
    const ranked = [...new Set([...focusFirst, ...byMentions])];
    const limit = this.maxEvents + focusFirst.length;
    const out: RawArticle[] = [];
    for (const e of ranked) {
      if (out.length >= limit) break;
      const meta = titles.get(e.url);
      const title = meta?.title ?? titleFromUrl(e.url);
      if (!title) continue;
      let host = "";
      try {
        host = new URL(e.url).hostname.replace(/^www\./, "");
      } catch {
        continue;
      }
      out.push({
        sourceName: `${meta?.domain ?? host} (via GDELT)`,
        sourceId: this.id,
        url: e.url,
        title,
        // GDELT donne la date d'indexation, parfois un jour après la parution : la date de l'URL, si plus ancienne, l'emporte.
        publishedAt: earlierDate(e.date, dateFromUrl(e.url)),
        lat: e.lat,
        lon: e.lon,
        placeHint: e.place,
        mentions: e.mentions,
        goldstein: e.goldstein,
      });
    }
    if (!events.size) throw new Error("Aucun événement GDELT récupéré");
    return out;
  }
}
