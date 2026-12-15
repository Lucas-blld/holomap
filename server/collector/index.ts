import type { Config } from "../config";
import type { Repo } from "../db";
import type { EventSource, Severity } from "../../shared/types";
import { NOTIFY_THRESHOLD } from "../../shared/types";
import type { Logger, NewsSource, RawArticle } from "./types";
import { buildSources } from "./sources";
import { clusterArticles, DEDUPE_LONG_WINDOW_MS, findExisting, type DedupeItem } from "./dedupe";
import { Enricher, eventTime, genericSummaryEn, resolvePlace, TRANSLATE_BATCH_SIZE, type EnrichInput, type Enriched } from "./enrich";
import { Geocoder, findPlaceInText } from "./geocode";
import { defaultSeverity, fold } from "./severity";
import { type Focus, inFocus, loadFocus, mentionsFocus } from "../focus";
import { UploadMatcher, VideoFinder, type Upload } from "./video";
import { RssSource } from "./sources/rss";

export interface CollectResult {
  ok: boolean;
  articlesRead: number;
  eventsCreated: number;
  eventsUpdated: number;
  errors: string[];
  durationMs: number;
}

const MAX_AGE_MS = 48 * 3600_000;
// Quota YouTube gratuit : 10 000 unités par jour. Une recherche coûte 100 unités ; lire les dernières
// vidéos d'une chaîne, 1 seule. Par collecte horaire : ~25 unités de lecture + 3 recherches = ~325,
// soit ~7 800 par jour, avec de la marge pour les collectes lancées à la main.
const MAX_VIDEO_SEARCHES_PER_RUN = 3;
// Traduction anglaise des événements enregistrés avant le bouton FR / EN : une requête de 100 par collecte,
// en plus du budget d'analyse, jusqu'à épuisement du stock (événements de la semaine affichée).
const TRANSLATE_WINDOW_MS = 8 * 24 * 3600_000;
// Articles récents jamais analysés (quota épuisé) repris à chaque collecte : 8 lots Groq de 8.
const BACKLOG_ANALYSIS_MAX = 64;
const PRIORITY_MIN_COVERAGE = 0.4;

export class Collector {
  readonly sources: NewsSource[];
  private readonly enricher: Enricher;
  private readonly geocoder: Geocoder;
  private readonly videos: VideoFinder;
  private readonly focus: Focus | null;
  private running: Promise<CollectResult> | null = null;

  constructor(
    private readonly repo: Repo,
    private readonly config: Config,
    private readonly log: Logger,
    sources?: NewsSource[],
  ) {
    this.focus = loadFocus(config.configDir);
    this.sources = sources ?? buildSources(config, log, this.focus);
    this.enricher = new Enricher(
      {
        anthropicKey: config.anthropicKey,
        claudeModel: config.claudeModel,
        geminiKey: config.geminiKey,
        geminiModels: config.geminiModels,
        geminiMaxRequestsPerRun: config.geminiMaxRequestsPerRun,
        groqKey: config.groqKey,
        groqModels: config.groqModels,
        groqMaxRequestsPerRun: config.groqMaxRequestsPerRun,
      },
      log,
    );
    this.geocoder = new Geocoder(repo, config.nominatimUserAgent, log);
    this.videos = new VideoFinder(config.youtubeKey, config.configDir, log, this.focus?.countries);
  }

  get features(): { claude: boolean; youtube: boolean; newsapi: boolean } {
    return {
      claude: this.enricher.enabled,
      youtube: this.videos.youtubeEnabled,
      newsapi: this.sources.some((s) => s.id === "newsapi" && s.enabled()),
    };
  }

  get aiLabel(): string {
    return this.enricher.label;
  }

  /** Lance une collecte (une seule à la fois : un appel concurrent réutilise la collecte en cours). */
  run(): Promise<CollectResult> {
    this.running ??= this.doRun().finally(() => (this.running = null));
    return this.running;
  }

  private async doRun(): Promise<CollectResult> {
    const t0 = Date.now();
    const runId = this.repo.startRun();
    const errors: string[] = [];
    let articlesRead = 0, eventsCreated = 0, eventsUpdated = 0;
    let sourcesOk = 0;
    const claudeFailuresBefore = this.enricher.failures;

    try {
      // 1. Lecture de toutes les sources ; une source en panne n'arrête jamais la collecte.
      const raw: RawArticle[] = [];
      for (const src of this.sources) {
        if (!src.enabled()) continue;
        try {
          const list = await src.fetchArticles();
          raw.push(...list);
          sourcesOk++;
          this.log.info(`[collect] ${src.name} : ${list.length} articles`);
          if (src instanceof RssSource) errors.push(...src.lastErrors);
        } catch (err) {
          const msg = `${src.name} : ${err instanceof Error ? err.message : String(err)}`;
          errors.push(msg);
          this.log.warn(`[collect] ${msg}`);
        }
      }
      articlesRead = raw.length;

      // 2. Filtrage : déjà connus, trop vieux, doublons d'URL.
      const now = Date.now();
      const seen = new Set<string>();
      const fresh = raw.filter((a) => {
        if (seen.has(a.url)) return false;
        seen.add(a.url);
        const age = now - new Date(a.publishedAt).getTime();
        return age <= MAX_AGE_MS && age >= -3600_000;
      });
      const known = this.repo.knownUrls(fresh.map((a) => a.url));
      const fresher = fresh.filter((a) => !known.has(a.url));

      // 3. Dédoublonnage entre articles (titre + proximité géographique + fenêtre de 6 h).
      let clusters = clusterArticles(fresher);
      // Plafond : la région suivie (config/focus.json) a son propre quota, en plus de celui du reste du monde ;
      // dans chacun, les événements repris par le plus de sources passent en premier.
      const isFocus = (c: RawArticle[]): boolean =>
        c.some((a) => mentionsFocus(this.focus, `${a.title} ${a.placeHint ?? ""}`) || (a.lat !== undefined && a.lon !== undefined && inFocus(this.focus, a.lat, a.lon)));
      const score = (c: RawArticle[]): number => c.length * 10 + Math.max(...c.map((a) => a.mentions ?? 0));
      const cap = this.config.maxArticlesPerRun;
      const byScore = clusters.sort((a, b) => score(b) - score(a));
      const focusClusters = byScore.filter(isFocus).slice(0, cap);
      const worldClusters = byScore.filter((c) => !isFocus(c)).slice(0, cap);
      if (this.focus) {
        this.log.info(
          `[collect] ${focusClusters.length} événement(s) ${this.focus.name} et ${worldClusters.length} du reste du monde ` +
            `(plafond ${cap} chacun, ${clusters.length} avant tri)`,
        );
      }
      clusters = [...focusClusters, ...worldClusters];

      // 4. Enrichissement Claude (un appel par lot) — valeurs par défaut si échec.
      const leads = clusters.map((c) => c.find((a) => a.description) ?? c[0]!);
      const inputs: EnrichInput[] = clusters.map((c, i) => ({
        title: leads[i]!.title,
        description: leads[i]!.description,
        sourceName: leads[i]!.sourceName,
        publishedAt: c.map((a) => a.publishedAt).sort()[0],
        placeHint: c.find((a) => a.placeHint)?.placeHint,
        mentions: Math.max(...c.map((a) => a.mentions ?? 0)),
        goldstein: Math.min(...c.map((a) => a.goldstein ?? 0)),
      }));
      // Le quota d'IA va d'abord aux événements qui comptent : gravité estimée, région suivie, reprise par plusieurs médias.
      const priority = (i: number): number =>
        defaultSeverity(inputs[i]!) * 10 + (isFocus(clusters[i]!) ? 15 : 0) + Math.min(clusters[i]!.length, 5) * 2;
      const order = clusters.map((_, i) => i).sort((a, b) => priority(b) - priority(a));
      const enrichedSorted = await this.enricher.enrichAll(order.map((i) => inputs[i]!));
      const enriched: Enriched[] = new Array(clusters.length);
      order.forEach((idx, k) => (enriched[idx] = enrichedSorted[k]!));

      // 5. Géocodage, rapprochement avec la base, enregistrement.
      const existing = this.repo.recentForDedupe(new Date(now - DEDUPE_LONG_WINDOW_MS).toISOString());
      let ungeolocated = 0;
      const feedVideos: { id: string; url: string; source: string }[] = [];
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i]!;
        const e = enriched[i]!;
        let withGeo = c.find((a) => a.lat !== undefined && a.lon !== undefined);
        const { place: ePlace, country: eCountry } = resolvePlace(e, c);
        // Coordonnées de la source (GDELT surtout) contredites par le lieu retenu :
        // « Houthis strike Saudi skyscraper » placé à Washington. Le titre l'emporte.
        if (withGeo && ePlace && !fold(withGeo.placeHint ?? "").includes(fold(ePlace))) withGeo = undefined;
        let lat = withGeo?.lat, lon = withGeo?.lon;
        let country = eCountry;
        let place = ePlace || withGeo?.placeHint || "";
        if (lat === undefined || lon === undefined) {
          const query = ePlace || findPlaceInText(c.map((a) => a.title).join(" ")) || "";
          const g = query ? await this.geocoder.geocode(query) : null;
          if (!g) {
            ungeolocated++;
            continue;
          }
          lat = g.lat;
          lon = g.lon;
          country ||= g.country;
          place ||= query;
        }
        const sources: EventSource[] = c.map((a) => ({ name: a.sourceName, url: a.url, title: a.title, publishedAt: a.publishedAt }));
        const occurredAt = eventTime(c.map((a) => a.publishedAt).sort()[0]!, e.eventDate);
        const located: DedupeItem[] = c.map((a) => ({ ...a, lat, lon }));
        // Titre français de l'IA : rapproche ce groupe d'un événement déjà créé à partir d'articles dans une autre langue.
        if (e.fromClaude) located.push({ title: e.titleFr, publishedAt: occurredAt, lat, lon, aiTitle: true });
        const match = findExisting(located, existing);
        const feedVideo = c.find((a) => a.videoUrl);
        if (match) {
          if (this.repo.mergeIntoEvent(match.id, sources, e.severity as Severity)) eventsUpdated++;
          continue;
        }
        const id = this.repo.insertEvent({
          title: e.titleFr,
          summary: e.summaryFr,
          titleEn: e.titleEn,
          summaryEn: e.summaryEn,
          category: e.category,
          severity: e.severity,
          lat,
          lon,
          place: place || "Lieu indéterminé",
          country,
          occurredAt,
          rawTitle: c[0]!.title,
          sources,
        });
        existing.push({ id, rawTitle: c[0]!.title, title: e.titleFr, lat, lon, occurredAt });
        eventsCreated++;
        if (feedVideo?.videoUrl) feedVideos.push({ id, url: feedVideo.videoUrl, source: feedVideo.sourceName });
      }
      if (ungeolocated) this.log.info(`[collect] ${ungeolocated} groupe(s) ignoré(s) faute de lieu identifiable`);

      // 6. Vidéos : flux RSS, puis dernières vidéos des chaînes d'info, puis recherche YouTube.
      for (const v of feedVideos) {
        const video = await this.videos.safe("flux", () => this.videos.fromFeed(v.url, v.source));
        if (video) this.repo.setVideo(v.id, video);
      }
      if (this.videos.youtubeEnabled) await this.attachVideos(now);

      // 7. Rattrapage avec le budget restant : articles récents jamais analysés, puis version anglaise des anciens.
      await this.analyzeBacklog(now);
      await this.translateBacklog(now);

      if (!this.enricher.enabled) this.log.info("[collect] aucune IA configurée (Claude ou Gemini) : titres et gravités par défaut");
      else {
        const failed = this.enricher.failures - claudeFailuresBefore;
        const done = enriched.filter((x) => x.fromClaude).length;
        const skipped = this.enricher.skippedForBudget;
        this.log.info(
          `[collect] enrichissement ${this.enricher.label} : ${done}/${clusters.length} événement(s) analysé(s)` +
            (skipped ? `, ${skipped} laissé(s) aux règles simples (quota gratuit)` : ""),
        );
        if (failed) errors.push(`${this.enricher.label} : ${failed} lot(s) en échec, valeurs par défaut utilisées`);
      }
    } catch (err) {
      errors.push(`Erreur inattendue : ${err instanceof Error ? err.message : String(err)}`);
      this.log.error(`[collect] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    }

    const ok = sourcesOk > 0;
    const result = { ok, articlesRead, eventsCreated, eventsUpdated, errors, durationMs: Date.now() - t0 };
    this.repo.finishRun(runId, result);
    this.log.info(
      `[collect] terminé en ${(result.durationMs / 1000).toFixed(1)} s : ${articlesRead} articles lus, ` +
        `${eventsCreated} événements créés, ${eventsUpdated} mis à jour, ${errors.length} erreur(s)`,
    );
    return result;
  }

  /** Analyse les articles récents laissés aux règles simples (quota de Gemini épuisé lors d'une collecte). */
  private async analyzeBacklog(now: number): Promise<void> {
    if (!this.enricher.enabled) return;
    const rows = this.repo.unanalyzed(new Date(now - MAX_AGE_MS).toISOString(), BACKLOG_ANALYSIS_MAX);
    if (!rows.length) return;
    const res = await this.enricher.enrichBacklog(
      rows.map((r) => ({
        title: r.rawTitle,
        description: r.summary.startsWith("Article de ") ? undefined : r.summary,
        sourceName: r.sourceName,
        publishedAt: r.occurredAt,
        placeHint: r.place,
      })),
    );
    let done = 0;
    rows.forEach((r, i) => {
      const a = res[i];
      if (!a) return;
      this.repo.setAnalysis(r.id, { title: a.titleFr, summary: a.summaryFr, titleEn: a.titleEn, summaryEn: a.summaryEn, category: a.category, severity: a.severity });
      done++;
    });
    this.log.info(`[collect] rattrapage : ${done}/${rows.length} article(s) récent(s) analysé(s) après coup`);
  }

  /** Traduit en anglais quelques événements anciens à chaque collecte (budget : config.translateRequestsPerRun). */
  private async translateBacklog(now: number): Promise<void> {
    const max = this.config.translateRequestsPerRun;
    if (!this.enricher.enabled || max <= 0) return;
    const rows = this.repo.untranslated(new Date(now - TRANSLATE_WINDOW_MS).toISOString(), max * TRANSLATE_BATCH_SIZE);
    if (!rows.length) return;
    const res = await this.enricher.translateAll(rows.map((r) => ({ title: r.title, summary: r.summary })), max);
    let done = 0;
    rows.forEach((r, i) => {
      const t = res[i];
      if (!t) return;
      this.repo.setTranslation(r.id, t.titleEn, genericSummaryEn(r.summary) ?? t.summaryEn);
      done++;
    });
    this.log.info(`[collect] traduction anglaise : ${done}/${rows.length} ancien(s) événement(s) traduit(s)`);
  }

  /**
   * Vidéos YouTube pour les événements des dernières 48 h encore sans vidéo :
   * 1. dernières vidéos des chaînes d'info, associées par les mots du titre (peu coûteux) ;
   * 2. recherche YouTube (coûteuse) pour quelques événements restés sans vidéo :
   *    gravité ≥ 3, ou ≥ 2 pour les pays/catégories prioritaires (config/trusted-channels.json), ceux-ci d'abord.
   */
  private async attachVideos(now: number): Promise<void> {
    const candidates = this.repo.eventsWithoutVideo(new Date(now - MAX_AGE_MS).toISOString());
    if (!candidates.length) return;

    // 1. Association avec les dernières vidéos des chaînes.
    const uploads = await this.videos.recentUploads();
    const matcher = new UploadMatcher(uploads);
    const proposed = new Map<string, Upload>();
    for (const ev of candidates) {
      const u = this.videos.isPriority(ev) ? matcher.match(ev, PRIORITY_MIN_COVERAGE) : matcher.match(ev);
      if (u) proposed.set(ev.id, u);
    }
    const embeddable = new Set((await this.videos.keepEmbeddable([...new Map([...proposed.values()].map((u) => [u.videoId, u])).values()])).map((u) => u.videoId));
    let matched = 0;
    for (const [id, u] of proposed) {
      if (!embeddable.has(u.videoId)) continue;
      this.repo.setVideo(id, { youtubeId: u.videoId, title: u.title, channel: u.channel });
      matched++;
    }

    // 2. Recherche pour les événements importants restés sans vidéo, jamais cherchés.
    const toSearch = candidates
      .filter((ev) => !ev.searched && !(proposed.has(ev.id) && embeddable.has(proposed.get(ev.id)!.videoId)))
      .map((ev) => ({ ev, priority: this.videos.isPriority(ev) }))
      .filter(({ ev, priority }) => ev.severity >= NOTIFY_THRESHOLD || (priority && ev.severity >= 2))
      .sort((a, b) => Number(b.priority) - Number(a.priority) || b.ev.severity - a.ev.severity || b.ev.occurredAt.localeCompare(a.ev.occurredAt))
      .slice(0, MAX_VIDEO_SEARCHES_PER_RUN);
    let found = 0;
    for (const { ev } of toSearch) {
      const since = new Date(new Date(ev.occurredAt).getTime() - MAX_AGE_MS).toISOString();
      const query = `${ev.titles[0] ?? ""} ${ev.place}`.slice(0, 120);
      const video = await this.videos.safe("recherche YouTube", () => this.videos.search(query, since));
      this.repo.setVideo(ev.id, video); // marque l'événement comme cherché, même sans résultat
      if (video) found++;
    }
    this.log.info(
      `[video] ${uploads.length} vidéo(s) récente(s) de chaînes, ${matched} associée(s) ; ` +
        `${toSearch.length} recherche(s) YouTube, ${found} vidéo(s) trouvée(s)`,
    );
  }
}
