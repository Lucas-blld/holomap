/**
 * Replace les événements des dernières 72 h d'après le lieu cité dans leur titre,
 * quand il contredit l'emplacement enregistré (ex. une frappe sur Riyad placée en Iran ou à Washington).
 * À relancer après avoir enrichi la liste des lieux de server/collector/geocode.ts.
 * Les points corrigés sont renvoyés aux navigateurs ouverts, sans nouvelle alerte.
 */
import { config } from "../server/config";
import { openDb, Repo } from "../server/db";
import { Geocoder, findPlaceInText } from "../server/collector/geocode";
import { defaultCategory, fold } from "../server/collector/severity";

const db = openDb(config.dbPath);
const repo = new Repo(db);
const log = { info: console.log, warn: console.warn, error: console.error };
const geocoder = new Geocoder(repo, config.nominatimUserAgent, log);

const since = new Date(Date.now() - 72 * 3600_000).toISOString();
const rows = db
  // Les événements analysés par l'IA (titre réécrit) gardent son lieu : il est plus juste que le premier lieu cité
  // (« Kuwait condemns Houthi attacks on Saudi Arabia » se passe à Riyad, pas au Koweït).
  .prepare("SELECT id, raw_title, place, category FROM events WHERE demo = 0 AND occurred_at >= ? AND title = raw_title")
  .all(since) as { id: string; raw_title: string; place: string; category: string }[];
const sourceTitles = db.prepare("SELECT title FROM sources WHERE event_id = ?");
const update = db.prepare(
  "UPDATE events SET lat = ?, lon = ?, place = ?, country = ?, category = ?, updated_at = ?, broadcast_at = NULL, alerted = 1 WHERE id = ?",
);

let moved = 0;
for (const r of rows) {
  const titles = [r.raw_title, ...(sourceTitles.all(r.id) as { title: string }[]).map((s) => s.title)];
  const place = titles.map((t) => findPlaceInText(t)).find(Boolean);
  if (!place || fold(r.place).includes(fold(place))) continue;
  const g = await geocoder.geocode(place);
  if (!g) continue;
  const category = r.category === "conflit" ? r.category : defaultCategory(r.raw_title);
  update.run(g.lat, g.lon, place, g.country, category, new Date().toISOString(), r.id);
  moved++;
  console.log(`${r.place || "?"}  →  ${place}   | ${r.raw_title.slice(0, 80)}`);
}
console.log(`${moved} événement(s) replacé(s) sur ${rows.length}.`);
