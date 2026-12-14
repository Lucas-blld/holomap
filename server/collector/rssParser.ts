import { XMLParser } from "fast-xml-parser";
import type { RawArticle } from "./types";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  removeNSPrefix: false,
  processEntities: true,
  htmlEntities: true,
  trimValues: true,
});

type Node = Record<string, unknown>;

const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function text(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (typeof v === "object" && "#text" in (v as Node)) return text((v as Node)["#text"]);
  return "";
}

/** Retire les balises HTML et compacte les espaces. */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", ndash: "–", mdash: "—" };

/** Décode les entités restées dans un bloc CDATA (fréquent dans les flux). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function stripHtml(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Garde un chapeau court : première(s) phrase(s), 280 caractères au plus. */
export function teaser(s: string, max = 280): string {
  const clean = stripHtml(s);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const dot = cut.lastIndexOf(". ");
  return dot > 80 ? cut.slice(0, dot + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

function toIso(s: string): string {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

const isVideoType = (t: string): boolean => /^video\//i.test(t) || /youtube|vimeo|\.mp4|\.m3u8/i.test(t);

/** Cherche une vidéo dans media:content, media:group et enclosure. */
function findVideo(item: Node): string | undefined {
  const candidates: Node[] = [
    ...asArray(item["media:content"] as Node | Node[]),
    ...asArray(item["media:group"] as Node | Node[]).flatMap((g) => asArray(g["media:content"] as Node | Node[])),
    ...asArray(item["enclosure"] as Node | Node[]),
  ];
  for (const c of candidates) {
    const url = text(c["@_url"]);
    const type = text(c["@_type"]);
    const medium = text(c["@_medium"]);
    if (url && (medium === "video" || isVideoType(type) || isVideoType(url))) return url;
  }
  const player = item["media:player"] as Node | undefined;
  if (player && text(player["@_url"])) return text(player["@_url"]);
  return undefined;
}

function geoPoint(item: Node): { lat: number; lon: number } | undefined {
  const p = text(item["georss:point"]);
  if (p) {
    const [lat, lon] = p.split(/\s+/).map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat: lat!, lon: lon! };
  }
  const lat = Number(text(item["geo:lat"]));
  const lon = Number(text(item["geo:long"]));
  if (text(item["geo:lat"]) && Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  return undefined;
}

/** Analyse un flux RSS 2.0 ou Atom et renvoie des articles bruts. */
export function parseFeed(xml: string, sourceName: string): RawArticle[] {
  const doc = parser.parse(xml) as Node;
  const out: RawArticle[] = [];

  const rss = doc["rss"] as Node | undefined;
  const rdf = doc["rdf:RDF"] as Node | undefined;
  const channel = (rss?.["channel"] ?? rdf?.["channel"]) as Node | undefined;
  const items = [...asArray(channel?.["item"] as Node | Node[]), ...asArray(rdf?.["item"] as Node | Node[])];
  for (const item of items) {
    const title = stripHtml(text(item["title"]));
    const link = text(item["link"]) || text((item["guid"] as Node | undefined)?.["#text"] ?? item["guid"]);
    if (!title || !/^https?:\/\//.test(link)) continue;
    out.push({
      sourceName,
      sourceId: "rss",
      url: link,
      title,
      description: teaser(text(item["description"]) || text(item["content:encoded"])),
      publishedAt: toIso(text(item["pubDate"]) || text(item["dc:date"])),
      videoUrl: findVideo(item),
      ...geoPoint(item),
    });
  }

  const feed = doc["feed"] as Node | undefined;
  for (const entry of asArray(feed?.["entry"] as Node | Node[])) {
    const title = stripHtml(text(entry["title"]));
    const links = asArray(entry["link"] as Node | Node[]);
    const alt = links.find((l) => !l["@_rel"] || l["@_rel"] === "alternate") ?? links[0];
    const link = alt ? text(alt["@_href"]) : "";
    if (!title || !/^https?:\/\//.test(link)) continue;
    const videoLink = links.find((l) => isVideoType(text(l["@_type"])));
    out.push({
      sourceName,
      sourceId: "rss",
      url: link,
      title,
      description: teaser(text(entry["summary"]) || text(entry["content"])),
      publishedAt: toIso(text(entry["published"]) || text(entry["updated"])),
      videoUrl: videoLink ? text(videoLink["@_href"]) : findVideo(entry),
      ...geoPoint(entry),
    });
  }
  return out;
}
