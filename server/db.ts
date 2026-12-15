import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Category, EventSource, EventVideo, HealthInfo, NewsEvent, Severity } from "../shared/types";
import { NOTIFY_THRESHOLD } from "../shared/types";

export type DB = Database.Database;

/** Événement sans vidéo, tel que l'association vidéo en a besoin. */
export interface VideoCandidate {
  id: string;
  titles: string[];
  place: string;
  country: string;
  category: Category;
  severity: Severity;
  occurredAt: string;
  /** Une recherche YouTube (coûteuse) a déjà été faite pour cet événement. */
  searched: boolean;
}

interface EventRow {
  id: string;
  title: string;
  summary: string;
  category: string;
  severity: number;
  lat: number;
  lon: number;
  place: string;
  country: string;
  occurred_at: string;
  created_at: string;
  updated_at: string;
  video_json: string | null;
  notify: number;
  demo: number;
  raw_title: string;
  title_en: string;
  summary_en: string;
}

interface SourceRow {
  event_id: string;
  name: string;
  url: string;
  title: string;
  published_at: string;
}

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL,
      severity INTEGER NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      place TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      raw_title TEXT NOT NULL DEFAULT '',
      video_json TEXT,
      video_checked INTEGER NOT NULL DEFAULT 0,
      notify INTEGER NOT NULL DEFAULT 0,
      alerted INTEGER NOT NULL DEFAULT 0,
      broadcast_at TEXT,
      demo INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_events_occurred ON events(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_events_broadcast ON events(broadcast_at);
    CREATE TABLE IF NOT EXISTS sources (
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      published_at TEXT NOT NULL,
      PRIMARY KEY (event_id, url)
    );
    CREATE INDEX IF NOT EXISTS idx_sources_url ON sources(url);
    CREATE TABLE IF NOT EXISTS geocache (
      query TEXT PRIMARY KEY,
      lat REAL,
      lon REAL,
      country TEXT,
      display TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collect_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      ok INTEGER NOT NULL DEFAULT 0,
      articles_read INTEGER NOT NULL DEFAULT 0,
      events_created INTEGER NOT NULL DEFAULT 0,
      events_updated INTEGER NOT NULL DEFAULT 0,
      errors_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  // Titre et résumé en anglais (bouton FR / EN), ajoutés après coup aux bases existantes.
  const cols = new Set((db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("title_en")) db.exec("ALTER TABLE events ADD COLUMN title_en TEXT NOT NULL DEFAULT ''");
  if (!cols.has("summary_en")) db.exec("ALTER TABLE events ADD COLUMN summary_en TEXT NOT NULL DEFAULT ''");
  return db;
}

function rowToEvent(r: EventRow, sources: EventSource[]): NewsEvent {
  return {
    id: r.id,
    title: r.title,
    summary: r.summary,
    ...(r.title_en ? { titleEn: r.title_en } : {}),
    ...(r.summary_en ? { summaryEn: r.summary_en } : {}),
    category: r.category as Category,
    severity: Math.min(5, Math.max(1, r.severity)) as Severity,
    lat: r.lat,
    lon: r.lon,
    place: r.place,
    country: r.country,
    occurredAt: r.occurred_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    sources,
    video: r.video_json ? (JSON.parse(r.video_json) as EventVideo) : null,
    notify: r.notify === 1,
    demo: r.demo === 1,
  };
}

export interface NewEventInput {
  title: string;
  summary: string;
  titleEn?: string;
  summaryEn?: string;
  category: Category;
  severity: Severity;
  lat: number;
  lon: number;
  place: string;
  country: string;
  occurredAt: string;
  rawTitle: string;
  sources: EventSource[];
  video?: EventVideo | null;
  demo?: boolean;
  /** Ne déclenche pas d'alerte (l'événement apparaît seulement sur le globe). */
  silent?: boolean;
}

export class Repo {
  constructor(readonly db: DB) {}

  private sourcesFor(ids: string[]): Map<string, EventSource[]> {
    const map = new Map<string, EventSource[]>();
    if (!ids.length) return map;
    const rows = this.db
      .prepare(`SELECT * FROM sources WHERE event_id IN (${ids.map(() => "?").join(",")}) ORDER BY published_at`)
      .all(...ids) as SourceRow[];
    for (const r of rows) {
      const list = map.get(r.event_id) ?? [];
      list.push({ name: r.name, url: r.url, title: r.title, publishedAt: r.published_at });
      map.set(r.event_id, list);
    }
    return map;
  }

  private hydrate(rows: EventRow[]): NewsEvent[] {
    const src = this.sourcesFor(rows.map((r) => r.id));
    return rows.map((r) => rowToEvent(r, src.get(r.id) ?? []));
  }

  getEvent(id: string): NewsEvent | null {
    const r = this.db.prepare("SELECT * FROM events WHERE id = ?").get(id) as EventRow | undefined;
    return r ? this.hydrate([r])[0]! : null;
  }

  listSince(sinceIso: string, limit = 2000): NewsEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE occurred_at >= ? ORDER BY occurred_at DESC LIMIT ?")
      .all(sinceIso, limit) as EventRow[];
    return this.hydrate(rows);
  }

  latestAlerts(limit = 50): NewsEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE notify = 1 ORDER BY created_at DESC LIMIT ?")
      .all(limit) as EventRow[];
    return this.hydrate(rows);
  }

  /** Événements récents pour le dédoublonnage (titre brut + coordonnées). */
  recentForDedupe(sinceIso: string): { id: string; rawTitle: string; title: string; lat: number; lon: number; occurredAt: string }[] {
    return (
      this.db
        .prepare("SELECT id, raw_title, title, lat, lon, occurred_at FROM events WHERE occurred_at >= ? AND demo = 0")
        .all(sinceIso) as { id: string; raw_title: string; title: string; lat: number; lon: number; occurred_at: string }[]
    ).map((r) => ({ id: r.id, rawTitle: r.raw_title, title: r.title, lat: r.lat, lon: r.lon, occurredAt: r.occurred_at }));
  }

  knownUrls(urls: string[]): Set<string> {
    if (!urls.length) return new Set();
    const rows = this.db
      .prepare(`SELECT url FROM sources WHERE url IN (${urls.map(() => "?").join(",")})`)
      .all(...urls) as { url: string }[];
    return new Set(rows.map((r) => r.url));
  }

  insertEvent(e: NewEventInput): string {
    const id = randomUUID();
    const now = new Date().toISOString();
    const notify = e.severity >= NOTIFY_THRESHOLD ? 1 : 0;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO events (id, title, summary, title_en, summary_en, category, severity, lat, lon, place, country, occurred_at,
             created_at, updated_at, raw_title, video_json, video_checked, notify, alerted, demo)
           VALUES (@id, @title, @summary, @titleEn, @summaryEn, @category, @severity, @lat, @lon, @place, @country, @occurredAt,
             @now, @now, @rawTitle, @video, @videoChecked, @notify, @alerted, @demo)`,
        )
        .run({
          id,
          title: e.title,
          summary: e.summary,
          titleEn: e.titleEn ?? "",
          summaryEn: e.summaryEn ?? "",
          category: e.category,
          severity: e.severity,
          lat: e.lat,
          lon: e.lon,
          place: e.place,
          country: e.country,
          occurredAt: e.occurredAt,
          now,
          rawTitle: e.rawTitle,
          video: e.video ? JSON.stringify(e.video) : null,
          videoChecked: e.video !== undefined ? 1 : 0,
          notify,
          alerted: e.silent ? 1 : 0,
          demo: e.demo ? 1 : 0,
        });
      this.addSources(id, e.sources);
    });
    tx();
    return id;
  }

  addSources(eventId: string, sources: EventSource[]): number {
    const stmt = this.db.prepare(
      "INSERT OR IGNORE INTO sources (event_id, name, url, title, published_at) VALUES (?, ?, ?, ?, ?)",
    );
    let added = 0;
    for (const s of sources) added += stmt.run(eventId, s.name, s.url, s.title, s.publishedAt).changes;
    return added;
  }

  /** Ajoute des sources à un événement existant ; peut relever sa gravité. Renvoie true si modifié. */
  mergeIntoEvent(eventId: string, sources: EventSource[], severity: Severity): boolean {
    const added = this.addSources(eventId, sources);
    const cur = this.db.prepare("SELECT severity FROM events WHERE id = ?").get(eventId) as { severity: number } | undefined;
    if (!cur) return false;
    const raise = severity > cur.severity;
    if (!added && !raise) return false;
    this.db
      .prepare(
        `UPDATE events SET updated_at = ?, broadcast_at = NULL,
           severity = MAX(severity, ?), notify = CASE WHEN MAX(severity, ?) >= ? THEN 1 ELSE notify END
         WHERE id = ?`,
      )
      .run(new Date().toISOString(), severity, severity, NOTIFY_THRESHOLD, eventId);
    return true;
  }

  setVideo(eventId: string, video: EventVideo | null): void {
    this.db
      .prepare("UPDATE events SET video_json = ?, video_checked = 1, updated_at = ?, broadcast_at = NULL WHERE id = ?")
      .run(video ? JSON.stringify(video) : null, new Date().toISOString(), eventId);
  }

  /** Événements sans version anglaise (enregistrés avant le bouton FR / EN), les plus récents d'abord. */
  untranslated(sinceIso: string, limit: number): { id: string; title: string; summary: string }[] {
    return this.db
      .prepare(
        `SELECT id, title, summary FROM events
         WHERE title_en = '' AND demo = 0 AND occurred_at >= ? ORDER BY occurred_at DESC LIMIT ?`,
      )
      .all(sinceIso, limit) as { id: string; title: string; summary: string }[];
  }

  /**
   * Événements récents que l'IA n'a jamais analysés (titre resté celui de la source, souvent en anglais),
   * les plus graves et les plus récents d'abord, avec le nom et la date de leur première source.
   */
  unanalyzed(sinceIso: string, limit: number): { id: string; rawTitle: string; summary: string; place: string; occurredAt: string; sourceName: string }[] {
    return this.db
      .prepare(
        `SELECT e.id, e.raw_title AS rawTitle, e.summary, e.place, e.occurred_at AS occurredAt,
           COALESCE((SELECT s.name FROM sources s WHERE s.event_id = e.id ORDER BY s.published_at LIMIT 1), '?') AS sourceName
         FROM events e WHERE e.demo = 0 AND e.title = e.raw_title AND e.raw_title <> '' AND e.occurred_at >= ?
         ORDER BY e.severity DESC, e.occurred_at DESC LIMIT ?`,
      )
      .all(sinceIso, limit) as { id: string; rawTitle: string; summary: string; place: string; occurredAt: string; sourceName: string }[];
  }

  /** Résultat d'une analyse tardive : textes, catégorie et gravité (le lieu ne change pas). */
  setAnalysis(eventId: string, a: { title: string; summary: string; titleEn: string; summaryEn: string; category: Category; severity: Severity }): void {
    this.db
      .prepare(
        `UPDATE events SET title = ?, summary = ?, title_en = ?, summary_en = ?, category = ?, severity = ?,
         updated_at = ?, broadcast_at = NULL WHERE id = ?`,
      )
      .run(a.title, a.summary, a.titleEn, a.summaryEn, a.category, a.severity, new Date().toISOString(), eventId);
  }

  setTranslation(eventId: string, titleEn: string, summaryEn: string): void {
    this.db
      .prepare("UPDATE events SET title_en = ?, summary_en = ?, updated_at = ?, broadcast_at = NULL WHERE id = ?")
      .run(titleEn, summaryEn, new Date().toISOString(), eventId);
  }

  /** Événements récents encore sans vidéo, avec les titres de toutes leurs sources (pour l'association). */
  eventsWithoutVideo(sinceIso: string, limit = 400): VideoCandidate[] {
    const rows = this.db
      .prepare(
        `SELECT id, raw_title, place, country, category, severity, occurred_at, video_checked FROM events
         WHERE video_json IS NULL AND demo = 0 AND occurred_at >= ? ORDER BY severity DESC, occurred_at DESC LIMIT ?`,
      )
      .all(sinceIso, limit) as {
      id: string; raw_title: string; place: string; country: string; category: string; severity: number; occurred_at: string; video_checked: number;
    }[];
    const titles = this.db.prepare("SELECT title FROM sources WHERE event_id = ?");
    return rows.map((r) => ({
      id: r.id,
      titles: [r.raw_title, ...(titles.all(r.id) as { title: string }[]).map((s) => s.title)].filter(Boolean),
      place: r.place,
      country: r.country,
      category: r.category as Category,
      severity: r.severity as Severity,
      occurredAt: r.occurred_at,
      searched: r.video_checked === 1,
    }));
  }

  /** Événements à diffuser sur le flux SSE (nouveaux ou modifiés), puis marqués comme diffusés. */
  takeUnbroadcast(): { event: NewsEvent; alert: boolean }[] {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE broadcast_at IS NULL ORDER BY created_at LIMIT 200")
      .all() as (EventRow & { alerted: number })[];
    if (!rows.length) return [];
    const events = this.hydrate(rows);
    const now = new Date().toISOString();
    const mark = this.db.prepare("UPDATE events SET broadcast_at = ?, alerted = CASE WHEN notify = 1 THEN 1 ELSE alerted END WHERE id = ?");
    const tx = this.db.transaction(() => rows.forEach((r) => mark.run(now, r.id)));
    tx();
    return events.map((event, i) => ({ event, alert: event.notify && rows[i]!.alerted === 0 }));
  }

  /** Au démarrage : tout ce qui existe est considéré comme déjà diffusé (pas de rafale d'alertes). */
  markAllBroadcast(): void {
    this.db.prepare("UPDATE events SET broadcast_at = ?, alerted = notify WHERE broadcast_at IS NULL").run(new Date().toISOString());
  }

  // ---- géocodage
  geocacheGet(query: string): { lat: number | null; lon: number | null; country: string | null; display: string | null } | undefined {
    return this.db.prepare("SELECT lat, lon, country, display FROM geocache WHERE query = ?").get(query.toLowerCase()) as
      | { lat: number | null; lon: number | null; country: string | null; display: string | null }
      | undefined;
  }

  geocacheSet(query: string, v: { lat: number | null; lon: number | null; country: string | null; display: string | null }): void {
    this.db
      .prepare("INSERT OR REPLACE INTO geocache (query, lat, lon, country, display, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(query.toLowerCase(), v.lat, v.lon, v.country, v.display, new Date().toISOString());
  }

  // ---- journal des collectes
  /** Clôture les collectes interrompues (arrêt du serveur en cours de collecte). */
  closeDanglingRuns(): void {
    this.db
      .prepare("UPDATE collect_runs SET finished_at = ?, errors_json = ? WHERE finished_at IS NULL")
      .run(new Date().toISOString(), JSON.stringify(["Collecte interrompue (arrêt du serveur)"]));
  }

  startRun(): number {
    return Number(this.db.prepare("INSERT INTO collect_runs (started_at) VALUES (?)").run(new Date().toISOString()).lastInsertRowid);
  }

  finishRun(id: number, r: { ok: boolean; articlesRead: number; eventsCreated: number; eventsUpdated: number; errors: string[] }): void {
    this.db
      .prepare(
        `UPDATE collect_runs SET finished_at = ?, ok = ?, articles_read = ?, events_created = ?, events_updated = ?, errors_json = ?
         WHERE id = ?`,
      )
      .run(new Date().toISOString(), r.ok ? 1 : 0, r.articlesRead, r.eventsCreated, r.eventsUpdated, JSON.stringify(r.errors), id);
  }

  health(sources: string[], features: HealthInfo["features"]): HealthInfo {
    const last = this.db.prepare("SELECT * FROM collect_runs ORDER BY id DESC LIMIT 1").get() as
      | { started_at: string; finished_at: string | null; ok: number; articles_read: number; events_created: number; events_updated: number; errors_json: string }
      | undefined;
    const ok = this.db.prepare("SELECT finished_at FROM collect_runs WHERE ok = 1 ORDER BY id DESC LIMIT 1").get() as
      | { finished_at: string }
      | undefined;
    return {
      ok: true,
      lastSuccessAt: ok?.finished_at ?? null,
      lastRun: last
        ? {
            startedAt: last.started_at,
            finishedAt: last.finished_at,
            ok: last.ok === 1,
            articlesRead: last.articles_read,
            eventsCreated: last.events_created,
            eventsUpdated: last.events_updated,
            errors: JSON.parse(last.errors_json) as string[],
          }
        : null,
      sources,
      features,
    };
  }

  // ---- valeurs diverses (indice GPR, en-têtes de cache…)
  kvGet<T>(key: string): T | null {
    const r = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }

  kvSet(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  deleteDemo(): number {
    return this.db.prepare("DELETE FROM events WHERE demo = 1").run().changes;
  }
}
