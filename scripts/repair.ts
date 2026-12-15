/**
 * Répare les événements des dernières heures (48 h par défaut : `npm run repair -- 72`) :
 * 1. dates GDELT : la date lue dans l'URL remplace la date d'indexation quand elle est plus ancienne ;
 * 2. nouvel enrichissement par l'IA (Gemini ou Claude) : date réelle de l'événement, lieu, titre, résumé ;
 *    le lieu du titre l'emporte quand l'ancien lieu venait d'un indice GDELT erroné ;
 * 3. fusion des doublons (même fait repris sur plusieurs jours ou dans plusieurs langues).
 * À lancer serveur arrêté. Les navigateurs ouverts doivent être rechargés pour voir les fusions.
 */
import { config } from "../server/config";
import { openDb, Repo } from "../server/db";
import { Enricher, eventTime, resolvePlace, type EnrichInput } from "../server/collector/enrich";
import { Geocoder } from "../server/collector/geocode";
import { defaultSeverity, fold } from "../server/collector/severity";
import { dateFromUrl, earlierDate } from "../server/collector/sources/gdelt";
import { findExisting, type DedupeItem } from "../server/collector/dedupe";
import { inFocus, loadFocus } from "../server/focus";

const args = process.argv.slice(2);
// --manquants : ne réanalyse que les événements que l'IA n'a pas encore traités (lots échoués sur le quota).
const onlyMissing = args.includes("--manquants");
const hours = Number(args.find((a) => !a.startsWith("--")) ?? 48);
const db = openDb(config.dbPath);
const repo = new Repo(db);
const log = { info: console.log, warn: console.warn, error: console.error };
const geocoder = new Geocoder(repo, config.nominatimUserAgent, log);
const since = new Date(Date.now() - hours * 3600_000).toISOString();

interface Row {
  id: string; title: string; raw_title: string; summary: string; place: string; country: string;
  lat: number; lon: number; occurred_at: string; severity: number;
}
interface Src { event_id: string; name: string; url: string; title: string; published_at: string }

const focus = loadFocus(config.configDir);
const isFocus = (e: Row) => inFocus(focus, e.lat, e.lon);
const events = (
  db
    .prepare(
      `SELECT id, title, raw_title, summary, place, country, lat, lon, occurred_at, severity FROM events
       WHERE demo = 0 AND (occurred_at >= ? OR created_at >= ?)${onlyMissing ? " AND title = raw_title" : ""}`,
    )
    .all(since, since) as Row[]
)
  // Le budget de requêtes s'épuise dans cet ordre : région suivie et événements graves d'abord.
  .sort((a, b) => b.severity * 10 + (isFocus(b) ? 15 : 0) - (a.severity * 10 + (isFocus(a) ? 15 : 0)) || b.occurred_at.localeCompare(a.occurred_at));
const sourcesOf = db.prepare("SELECT * FROM sources WHERE event_id = ? ORDER BY published_at");
console.log(`${events.length} événement(s) depuis ${hours} h${onlyMissing ? " pas encore analysé(s) par l'IA" : ""}`);

// 1. Dates GDELT lues dans l'URL.
const setSrcDate = db.prepare("UPDATE sources SET published_at = ? WHERE event_id = ? AND url = ?");
let redatedSources = 0;
for (const e of events) {
  for (const s of sourcesOf.all(e.id) as Src[]) {
    if (!s.name.endsWith("(via GDELT)")) continue;
    const d = earlierDate(s.published_at, dateFromUrl(s.url));
    if (d !== s.published_at) {
      setSrcDate.run(d, e.id, s.url);
      redatedSources++;
    }
  }
}
console.log(`1. ${redatedSources} source(s) GDELT redatée(s) d'après leur URL`);

// 2. Nouvel enrichissement.
const enricher = new Enricher(
  {
    anthropicKey: config.anthropicKey,
    claudeModel: config.claudeModel,
    geminiKey: config.geminiKey,
    geminiModels: config.geminiModels,
    // Réparation ponctuelle : quelques requêtes de plus qu'une collecte, sans vider le quota du jour.
    geminiMaxRequestsPerRun: Number(process.env.REPAIR_MAX_REQUESTS ?? 6),
    groqKey: config.groqKey,
    groqModels: config.groqModels,
    groqMaxRequestsPerRun: config.groqMaxRequestsPerRun,
  },
  log,
);
if (!enricher.enabled) {
  console.log("2. aucune IA configurée : étape sautée");
} else {
  const srcs = events.map((e) => sourcesOf.all(e.id) as Src[]);
  const inputs: EnrichInput[] = events.map((e, i) => {
    const s = srcs[i]!;
    const generic = e.summary.startsWith("Article de ");
    return {
      title: e.raw_title,
      description: generic ? undefined : e.summary,
      sourceName: s[0]?.name ?? "?",
      publishedAt: s[0]?.published_at ?? e.occurred_at,
    };
  });
  console.log(`2. enrichissement de ${inputs.length} événement(s) par ${enricher.label}…`);
  const out = await enricher.enrichAll(inputs);
  const upd = db.prepare(
    `UPDATE events SET title = ?, summary = ?, title_en = ?, summary_en = ?, category = ?, severity = ?, occurred_at = ?, lat = ?, lon = ?, place = ?, country = ?,
     updated_at = ?, broadcast_at = NULL, alerted = 1 WHERE id = ?`,
  );
  const setDate = db.prepare("UPDATE events SET occurred_at = ?, severity = ?, updated_at = ?, broadcast_at = NULL, alerted = 1 WHERE id = ?");
  let enriched = 0, moved = 0, redated = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    const r = out[i]!;
    const firstPub = srcs[i]![0]?.published_at ?? e.occurred_at;
    const occurred = eventTime(firstPub, r.eventDate);
    if (!r.fromClaude) {
      // Sans réponse de l'IA : date corrigée si une source GDELT a été redatée, gravité recalculée
      // avec les règles actuelles (répercussions sur le monde), jamais abaissée.
      const sevNow = Math.max(e.severity, defaultSeverity({ title: e.raw_title, description: inputs[i]!.description }));
      if (occurred < e.occurred_at || sevNow !== e.severity) {
        setDate.run(occurred < e.occurred_at ? occurred : e.occurred_at, sevNow, new Date().toISOString(), e.id);
        if (occurred < e.occurred_at) redated++;
      }
      continue;
    }
    enriched++;
    if (occurred.slice(0, 10) !== e.occurred_at.slice(0, 10)) redated++;
    // L'ancien lieu sert d'indice : s'il ne fait que se répéter alors que le titre dit autre chose, le titre gagne.
    const { place, country } = resolvePlace(r, srcs[i]!.map((s) => ({ title: s.title, placeHint: e.place })));
    let geo = { lat: e.lat, lon: e.lon, place: e.place, country: e.country };
    if (place && !fold(e.place).includes(fold(place.split(",")[0]!)) && !fold(place).includes(fold(e.place))) {
      const g = await geocoder.geocode(place);
      if (g) {
        geo = { lat: g.lat, lon: g.lon, place, country: country || g.country };
        moved++;
        console.log(`   lieu : ${e.place}  →  ${place}   | ${e.raw_title.slice(0, 70)}`);
      }
    }
    upd.run(r.titleFr, r.summaryFr, r.titleEn, r.summaryEn, r.category, Math.max(r.severity, 1), occurred, geo.lat, geo.lon, geo.place, geo.country,
      new Date().toISOString(), e.id);
  }
  console.log(`2. ${enriched} enrichi(s), ${redated} redaté(s), ${moved} déplacé(s)`);
}

// 3. Fusion des doublons, du plus ancien au plus récent.
const fresh = db
  .prepare("SELECT id, title, raw_title, lat, lon, occurred_at, severity FROM events WHERE demo = 0 AND (occurred_at >= ? OR created_at >= ?) ORDER BY occurred_at")
  .all(since, since) as Row[];
const kept: { id: string; rawTitle: string; title: string; lat: number; lon: number; occurredAt: string; severity: number }[] = [];
const moveSources = db.prepare(
  "UPDATE OR IGNORE sources SET event_id = ? WHERE event_id = ?",
);
const del = db.prepare("DELETE FROM events WHERE id = ?");
const bump = db.prepare("UPDATE events SET severity = MAX(severity, ?), updated_at = ?, broadcast_at = NULL, alerted = 1 WHERE id = ?");
let merged = 0;
for (const e of fresh) {
  const items: DedupeItem[] = [
    { title: e.raw_title, publishedAt: e.occurred_at, lat: e.lat, lon: e.lon },
    { title: e.title, publishedAt: e.occurred_at, lat: e.lat, lon: e.lon, aiTitle: e.title !== e.raw_title },
  ];
  const match = findExisting(items, kept);
  if (!match) {
    kept.push({ id: e.id, rawTitle: e.raw_title, title: e.title, lat: e.lat, lon: e.lon, occurredAt: e.occurred_at, severity: e.severity });
    continue;
  }
  db.transaction(() => {
    moveSources.run(match.id, e.id);
    bump.run(e.severity, new Date().toISOString(), match.id);
    del.run(e.id);
  })();
  merged++;
  console.log(`   fusion : « ${e.title.slice(0, 60)} »  →  « ${match.title.slice(0, 60)} »`);
}
console.log(`3. ${merged} doublon(s) fusionné(s)`);

// Contrôle : la visite du FBI à Moscou.
for (const r of db.prepare("SELECT title, place, occurred_at, (SELECT COUNT(*) FROM sources s WHERE s.event_id = e.id) AS n FROM events e WHERE raw_title LIKE '%FBI%' OR title LIKE '%FBI%'").all() as any[]) {
  console.log(`   contrôle : ${r.occurred_at.slice(0, 16)} | ${r.place} | ${r.n} source(s) | ${r.title}`);
}
