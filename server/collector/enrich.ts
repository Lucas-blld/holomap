import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { CATEGORIES, type Category, type Severity } from "../../shared/types";
import { defaultCategory, defaultSeverity } from "./severity";
import { findPlaceInText } from "./geocode";
import type { Logger } from "./types";

export interface EnrichInput {
  title: string;
  description?: string;
  sourceName: string;
  /** Date de parution de l'article (ISO) : sert au modèle à dater l'événement (« lundi », « hier »…). */
  publishedAt?: string;
  placeHint?: string;
  mentions?: number;
  goldstein?: number;
}

export interface Enriched {
  titleFr: string;
  summaryFr: string;
  /** Mêmes titre et résumé en anglais (bouton FR / EN du site). */
  titleEn: string;
  summaryEn: string;
  category: Category;
  severity: Severity;
  /** Lieu principal, en clair (ex. « Kharkiv, Ukraine »). Vide si inconnu. */
  place: string;
  /** Code pays ISO 3166-1 alpha-2, vide si inconnu. */
  country: string;
  /** Jour où l'événement a eu lieu (AAAA-MM-JJ) s'il est antérieur à la parution ; vide sinon. */
  eventDate: string;
  /** Vrai si les valeurs viennent d'un modèle (Claude, Gemini ou Groq), faux si ce sont les valeurs par défaut. */
  fromClaude: boolean;
}

export interface EnricherOptions {
  anthropicKey: string;
  claudeModel: string;
  geminiKey: string;
  /** Modèles Gemini essayés dans l'ordre (le suivant sert si le premier est saturé). */
  geminiModels: string[];
  /** Requêtes Gemini au plus par collecte (budget du niveau gratuit). */
  geminiMaxRequestsPerRun?: number;
  /** Groq (gratuit, compatible OpenAI) : secours quand Gemini est saturé ou à court de quota. */
  groqKey?: string;
  groqModels?: string[];
  /** Requêtes Groq au plus par collecte. */
  groqMaxRequestsPerRun?: number;
}

// Schéma de sortie structurée. Les bornes (1..5, ISO à 2 lettres) sont revérifiées après coup.
const ItemSchema = z.object({
  index: z.number().int(),
  title_fr: z.string(),
  summary_fr: z.string(),
  title_en: z.string(),
  summary_en: z.string(),
  category: z.enum(CATEGORIES),
  severity: z.number().int(),
  place: z.string(),
  country_iso: z.string(),
  event_date: z.string(),
});
const BatchSchema = z.object({ items: z.array(ItemSchema) });

const SYSTEM = `Tu es un éditeur d'un fil d'actualité mondial bilingue, en français et en anglais.
Pour chaque article (titre + chapeau éventuel), produis :
- title_fr : un titre court et factuel en français (80 caractères au plus), sans sensationnalisme.
- summary_fr : un résumé de 2 phrases, en français, rédigé avec tes propres mots à partir des seules informations fournies. Ne recopie pas le texte source et n'invente aucun détail.
- title_en et summary_en : le même titre et le même résumé, en anglais (mêmes règles, même contenu).
- category : conflit, politique, economie, catastrophe (catastrophe naturelle), technologie ou sante.
- severity : gravité de 1 à 5, au sens des RÉPERCUSSIONS POSSIBLES SUR LE MONDE (sécurité internationale, équilibres géopolitiques, énergie, économie mondiale), pas seulement du bilan sur place. Les PROPOS comptent autant que les actes : juge un discours, une déclaration ou une menace par ce qu'il peut déclencher (menace de frappe d'un chef d'État, ultimatum, rejet d'un cessez-le-feu, rhétorique nucléaire, annonce de représailles).
  1 = aucune portée hors du cadre local (culture, sport, faits divers, vie des entreprises) ;
  2 = portée nationale limitée (politique intérieure courante, incident sans suite prévisible) ;
  3 = répercussions régionales ou sur les relations entre États : frappe ou attaque dans un conflit en cours, déclaration diplomatique d'une puissance, sanctions, crise politique dans un pays clé ;
  4 = répercussions internationales importantes : frappe meurtrière ou visant une capitale ou une infrastructure stratégique (pétrole, gaz, ports, détroit d'Ormuz, mer Rouge, sites nucléaires), menace explicite d'un État contre un autre, échec ou rupture d'une négociation majeure, choc sur l'énergie ou les marchés ;
  5 = peut changer l'équilibre mondial : affrontement direct entre États, escalade majeure (nouveau front, mobilisation, ultimatum, entrée en guerre d'un nouvel acteur), menace ou usage nucléaire, attaque de masse, catastrophe de très grande ampleur.
  Une guerre en cours n'est pas une routine : ne sous-note pas ses événements parce qu'ils se répètent. Mais ne surnote pas non plus un fait local sans portée internationale.
- place : le lieu principal où se déroule l'événement, le plus précis possible, sous la forme « Ville, Pays » ou « Région, Pays » ou « Pays », en anglais pour faciliter le géocodage. Pas le siège du média. Chaîne vide si aucun lieu identifiable.
  Le « lieu indiqué par la source » est calculé automatiquement et souvent faux (ville du média, pays cité ailleurs dans le texte) : le lieu nommé dans le titre ou le chapeau l'emporte toujours. N'utilise ce lieu indiqué que si le titre et le chapeau ne situent pas l'événement.
- country_iso : code ISO 3166-1 alpha-2 du pays de ce lieu, chaîne vide si inconnu.
- event_date : le jour où l'événement lui-même a eu lieu, au format AAAA-MM-JJ, s'il est antérieur à la date de parution et que le titre ou le chapeau permettent de le déterminer (« lundi », « hier », « le 8 décembre », « last week » : calcule à partir de la date de parution). Chaîne vide si c'est le jour de parution ou si tu ne sais pas. N'invente jamais de date.
Renvoie un élément par article, avec le même index.`;

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
/** « mercredi 2026-12-10 » : le jour de la semaine aide le modèle à résoudre « lundi », « hier »… */
function frenchDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${DAYS[d.getUTCDay()]} ${iso.slice(0, 10)}`;
}

/**
 * Date d'événement renvoyée par le modèle, gardée seulement si elle est bien formée,
 * strictement antérieure au jour de parution et pas plus de 14 jours avant (au-delà, c'est un rappel historique).
 */
export function validEventDate(value: string, publishedAt?: string): string {
  const v = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !publishedAt) return "";
  const t = Date.parse(`${v}T12:00:00Z`);
  const pubDay = Date.parse(`${publishedAt.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(t) || !Number.isFinite(pubDay)) return "";
  if (t >= pubDay || pubDay - t > 14 * 86400_000) return "";
  return v;
}

/**
 * Moment affiché pour l'événement : la date de parution la plus ancienne, sauf si le modèle
 * a établi que l'événement a eu lieu un jour antérieur (midi UTC ce jour-là, faute d'heure précise).
 */
export function eventTime(firstPublished: string, eventDate: string): string {
  if (!eventDate) return firstPublished;
  const iso = `${eventDate}T12:00:00.000Z`;
  return Date.parse(iso) < Date.parse(firstPublished) ? iso : firstPublished;
}

/**
 * Lieu retenu pour un groupe d'articles. Le modèle reçoit le lieu calculé par la source (GDELT),
 * souvent faux, et le recopie parfois. Si son lieu ne fait que reprendre cet indice alors que
 * le titre nomme un autre lieu, le lieu du titre l'emporte (« Fbi moscow visit » placé en Iran).
 */
export function resolvePlace(
  e: Pick<Enriched, "place" | "country" | "fromClaude">,
  articles: { title: string; placeHint?: string }[],
): { place: string; country: string } {
  const titlePlace = findPlaceInText(articles.map((a) => a.title).join(" "));
  if (!e.fromClaude || !titlePlace) return { place: e.place, country: e.country };
  const fp = foldText(e.place);
  if (fp.includes(foldText(titlePlace))) return { place: e.place, country: e.country };
  const hints = articles.map((a) => foldText(a.placeHint ?? "")).filter(Boolean);
  const head = fp.split(",")[0]!.trim();
  const echoesHint = !fp || hints.some((h) => h.includes(head) || head.includes(h.split(",")[0]!.trim()));
  return echoesHint ? { place: titlePlace, country: "" } : { place: e.place, country: e.country };
}

const foldText = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Valeurs par défaut, utilisées si Claude n'est pas configuré ou si l'appel échoue. */
export function defaultEnrichment(a: EnrichInput): Enriched {
  return {
    titleFr: a.title,
    summaryFr: a.description ? a.description : `Article de ${a.sourceName}. Ouvre la source pour lire le détail.`,
    titleEn: a.title,
    summaryEn: a.description ? a.description : `Article from ${a.sourceName}. Open the source for details.`,
    category: defaultCategory(a.title, a.description),
    severity: defaultSeverity(a),
    // Le lieu cité dans le titre d'abord : celui fourni par la source (GDELT) est souvent la ville du média.
    place: findPlaceInText(a.title) || a.placeHint || findPlaceInText(a.description ?? "") || "",
    country: "",
    eventDate: "",
    fromClaude: false,
  };
}

type Batch = z.infer<typeof BatchSchema>;

/** Schéma de réponse Gemini (sous-ensemble OpenAPI), équivalent de BatchSchema. */
const GEMINI_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          index: { type: "INTEGER" },
          title_fr: { type: "STRING" },
          summary_fr: { type: "STRING" },
          title_en: { type: "STRING" },
          summary_en: { type: "STRING" },
          category: { type: "STRING", enum: [...CATEGORIES] },
          severity: { type: "INTEGER" },
          place: { type: "STRING" },
          country_iso: { type: "STRING" },
          event_date: { type: "STRING" },
        },
        required: ["index", "title_fr", "summary_fr", "title_en", "summary_en", "category", "severity", "place", "country_iso", "event_date"],
      },
    },
  },
  required: ["items"],
};
/** Traduction seule (événements enregistrés avant le bouton FR / EN) : sortie courte, gros lots. */
const TranslateSchema = z.object({
  items: z.array(z.object({ index: z.number().int(), title_en: z.string(), summary_en: z.string() })),
});
type TranslateBatch = z.infer<typeof TranslateSchema>;
const GEMINI_TRANSLATE_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { index: { type: "INTEGER" }, title_en: { type: "STRING" }, summary_en: { type: "STRING" } },
        required: ["index", "title_en", "summary_en"],
      },
    },
  },
  required: ["items"],
};
const TRANSLATE_SYSTEM = `Tu traduis en anglais les titres et résumés d'un fil d'actualité rédigé en français.
Pour chaque élément, renvoie title_en (80 caractères au plus) et summary_en : une traduction fidèle, naturelle et factuelle,
sans rien ajouter ni retrancher. Si le texte est déjà en anglais, garde-le tel quel. Renvoie un élément par entrée, avec le même index.`;
/** Événements par requête de traduction : la sortie est courte, un lot peut être plus gros qu'en analyse. */
export const TRANSLATE_BATCH_SIZE = 100;

export interface TranslateInput {
  title: string;
  summary: string;
}
export interface Translation {
  titleEn: string;
  summaryEn: string;
}

/** Résumé générique « Article de X. … » : traduit sans IA. */
export function genericSummaryEn(summary: string): string | null {
  const m = /^Article de (.+?)\. Ouvre la source pour lire le détail\.$/.exec(summary.trim());
  return m ? `Article from ${m[1]}. Open the source for details.` : null;
}

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** Écart minimal entre deux appels Gemini : le niveau gratuit limite le nombre de requêtes par minute. */
const GEMINI_MIN_GAP_MS = 4500;
/** Pause avant le second tour quand tous les modèles sont saturés (erreurs 503 souvent passagères). */
const GEMINI_RETRY_PAUSE_MS = 15_000;
/** Articles par requête Gemini : le niveau gratuit limite les requêtes (20 par jour et par modèle), pas leur taille. */
const GEMINI_BATCH_SIZE = 40;

/** Groq (niveau gratuit) : limite de jetons par minute et par modèle, donc des lots plus petits. */
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_BATCH_SIZE = 8;
const GROQ_TRANSLATE_BATCH_SIZE = 15;
const GROQ_MIN_GAP_MS = 2000;
/** Attente maximale quand tous les modèles Groq ont atteint leur limite par minute. */
const GROQ_MAX_WAIT_MS = 65_000;
const ENRICH_SHAPE =
  `{"items":[{"index":0,"title_fr":"","summary_fr":"","title_en":"","summary_en":"","category":"conflit|politique|economie|catastrophe|technologie|sante",` +
  `"severity":1,"place":"","country_iso":"","event_date":""}]}`;
const TRANSLATE_SHAPE = `{"items":[{"index":0,"title_en":"","summary_en":""}]}`;

class ProviderError extends Error {
  constructor(message: string, readonly fatal = false) {
    super(message);
  }
}

type Provider = "claude" | "gemini" | "groq";

/** « Please try again in 1m2.5s » / « 7m12s » / « 850ms » → millisecondes. */
export function groqRetryMs(message: string): number | null {
  const m = /try again in ((?:\d+h)?(?:\d+m(?!s))?(?:[\d.]+s)?(?:[\d.]+ms)?)/i.exec(message);
  if (!m || !m[1]) return null;
  let ms = 0;
  for (const [, n, u] of m[1].matchAll(/([\d.]+)(h|ms|m|s)/g)) {
    const v = Number(n);
    ms += u === "h" ? v * 3600_000 : u === "m" ? v * 60_000 : u === "s" ? v * 1000 : v;
  }
  return ms > 0 ? Math.ceil(ms) : null;
}

export class Enricher {
  private client: Anthropic | null;
  private lastGeminiCall = 0;
  /** Modèle Gemini qui a répondu en dernier (affiché dans les journaux). */
  private geminiUsed = "";
  private geminiSticky = "";
  /** Clé refusée : on ne réessaie plus jusqu'au redémarrage. */
  private geminiDisabled = false;
  /** Modèles Gemini dont le quota quotidien gratuit est épuisé, jusqu'à quand (ms). */
  private exhausted = new Map<string, number>();
  private groqDisabled = false;
  private lastGroqCall = 0;
  private groqUsed = "";
  /** Modèles Groq épuisés pour la journée, ou au repos jusqu'à la minute suivante (ms). */
  private groqExhausted = new Map<string, number>();
  private groqCooling = new Map<string, number>();
  /** Requêtes Groq encore permises pendant la collecte en cours. */
  private groqBudget: number;
  calls = 0;
  failures = 0;
  /** Événements laissés aux règles simples à la dernière collecte, faute de quota. */
  skippedForBudget = 0;
  /** Événements analysés par Groq à la dernière collecte (secours de Gemini). */
  groqItems = 0;

  constructor(
    private readonly opts: EnricherOptions,
    private readonly log: Logger,
    private readonly claudeBatchSize = 20,
  ) {
    this.client = opts.anthropicKey ? new Anthropic({ apiKey: opts.anthropicKey }) : null;
    this.groqBudget = opts.groqMaxRequestsPerRun ?? 14;
  }

  /** Modèles Gemini encore utilisables aujourd'hui. */
  private availableGeminiModels(): string[] {
    const now = Date.now();
    return this.opts.geminiModels.filter((m) => (this.exhausted.get(m) ?? 0) <= now);
  }

  private availableGroqModels(): string[] {
    const now = Date.now();
    return (this.opts.groqModels ?? []).filter((m) => (this.groqExhausted.get(m) ?? 0) <= now);
  }

  private get geminiUsable(): boolean {
    return !!this.opts.geminiKey && !this.geminiDisabled && this.availableGeminiModels().length > 0;
  }

  /** Groq sert de secours à Gemini, dans la limite de son budget par collecte. */
  private get groqUsable(): boolean {
    return !!this.opts.groqKey && !this.groqDisabled && this.groqBudget > 0 && this.availableGroqModels().length > 0;
  }

  /** Fournisseur principal : Claude s'il a une clé, sinon Gemini, sinon Groq, sinon aucun (règles simples). */
  get provider(): Provider | null {
    if (this.client) return "claude";
    if (this.opts.geminiKey && !this.geminiDisabled) return "gemini";
    if (this.opts.groqKey && !this.groqDisabled) return "groq";
    return null;
  }

  get enabled(): boolean {
    return this.provider !== null;
  }

  get label(): string {
    if (this.provider === "claude") return `Claude (${this.opts.claudeModel})`;
    const groq = `Groq (${this.groqUsed || this.opts.groqModels?.[0] || "?"})`;
    if (this.provider === "groq") return groq;
    const gemini = `Gemini (${this.geminiUsed || this.opts.geminiModels[0]})`;
    return this.groqItems ? `${gemini} + ${groq}` : gemini;
  }

  /**
   * Enrichit une liste d'articles par lots (un appel par lot). Ne perd jamais un article.
   * Les articles doivent arriver par ordre de priorité : avec Gemini gratuit, seuls les
   * `maxBatches` premiers lots sont envoyés ; Groq (s'il est configuré) prend la suite,
   * dans la limite de son budget ; le reste garde les règles simples.
   */
  async enrichAll(items: EnrichInput[], maxBatches = Infinity): Promise<Enriched[]> {
    const out: Enriched[] = items.map(defaultEnrichment);
    this.skippedForBudget = 0;
    this.groqItems = 0;
    this.groqBudget = this.opts.groqMaxRequestsPerRun ?? 14;
    if (!this.enabled) return out;
    const fill = (start: number, res: (Enriched | null)[]): void =>
      res.forEach((r, i) => {
        if (r) out[start + i] = r;
      });
    if (this.client) {
      for (let start = 0; start < items.length; start += this.claudeBatchSize) {
        if (start / this.claudeBatchSize >= maxBatches) {
          this.skippedForBudget = items.length - start;
          break;
        }
        const batch = items.slice(start, start + this.claudeBatchSize);
        fill(start, (await this.tryEnrich("claude", batch)) ?? this.failed(batch));
      }
      return out;
    }
    const geminiLimit = Math.min(maxBatches, this.opts.geminiMaxRequestsPerRun ?? Infinity);
    let geminiSent = 0;
    let geminiDown = false; // Gemini en panne pendant cette collecte : Groq prend le relais.
    let start = 0;
    while (start < items.length) {
      if (!geminiDown && geminiSent < geminiLimit && this.geminiUsable) {
        geminiSent++;
        const batch = items.slice(start, start + GEMINI_BATCH_SIZE);
        const res = await this.tryEnrich("gemini", batch);
        if (res) {
          fill(start, res);
          start += batch.length;
          continue;
        }
        geminiDown = true;
        if (!this.groqUsable) {
          this.failures++;
          start += batch.length; // lot laissé aux règles simples
        }
        continue; // le même lot repart vers Groq
      }
      if (this.groqUsable) {
        this.groqBudget--;
        const batch = items.slice(start, start + GROQ_BATCH_SIZE);
        const res = await this.tryEnrich("groq", batch);
        if (res) {
          fill(start, res);
          this.groqItems += res.filter(Boolean).length;
        } else this.failures++;
        start += batch.length;
        continue;
      }
      this.skippedForBudget = items.length - start;
      break;
    }
    return out;
  }

  /**
   * Analyse tardive d'articles laissés aux règles simples lors de collectes précédentes : Claude s'il est
   * configuré, sinon Groq seulement (le quota de Gemini est réservé aux nouveaux articles). null si non analysé.
   */
  async enrichBacklog(items: EnrichInput[]): Promise<(Enriched | null)[]> {
    const out: (Enriched | null)[] = items.map(() => null);
    const size = this.client ? this.claudeBatchSize : GROQ_BATCH_SIZE;
    for (let start = 0; start < items.length; start += size) {
      const p: Provider | null = this.client ? "claude" : this.groqUsable ? "groq" : null;
      if (!p) break;
      if (p === "groq") this.groqBudget--;
      const batch = items.slice(start, start + size);
      const res = await this.tryEnrich(p, batch);
      res?.forEach((r, i) => (out[start + i] = r));
    }
    return out;
  }

  private failed<T>(batch: unknown[]): (T | null)[] {
    this.failures++;
    return batch.map(() => null);
  }

  /** Un lot vers un fournisseur ; null en cas d'échec (journalisé). */
  private async tryEnrich(p: Provider, batch: EnrichInput[]): Promise<(Enriched | null)[] | null> {
    const lines = batch.map((a, i) => {
      const parts = [`[${i}] Source : ${a.sourceName}`, `Titre : ${a.title}`];
      if (a.publishedAt) parts.push(`Parution : ${frenchDay(a.publishedAt)}`);
      if (a.description) parts.push(`Chapeau : ${a.description.slice(0, 600)}`);
      if (a.placeHint) parts.push(`Lieu indiqué par la source : ${a.placeHint}`);
      return parts.join("\n");
    });
    const user = `Articles :\n\n${lines.join("\n\n")}`;
    const parsed = await this.attempt(p, () =>
      this.ask(p, user, SYSTEM, GEMINI_SCHEMA, BatchSchema, ENRICH_SHAPE, 4000),
    );
    if (!parsed) return null;
    const result: (Enriched | null)[] = batch.map(() => null);
    for (const it of parsed.items) {
      if (it.index < 0 || it.index >= batch.length) continue;
      const sev = Math.min(5, Math.max(1, Math.round(it.severity))) as Severity;
      const iso = /^[A-Za-z]{2}$/.test(it.country_iso.trim()) ? it.country_iso.trim().toUpperCase() : "";
      const src = batch[it.index]!;
      result[it.index] = {
        eventDate: validEventDate(it.event_date, src.publishedAt),
        titleFr: it.title_fr.trim().slice(0, 140) || src.title,
        summaryFr: it.summary_fr.trim() || defaultEnrichment(src).summaryFr,
        titleEn: it.title_en.trim().slice(0, 140) || src.title,
        summaryEn: it.summary_en.trim() || defaultEnrichment(src).summaryEn,
        category: it.category,
        severity: sev,
        place: it.place.trim(),
        country: iso,
        fromClaude: true,
      };
    }
    return result;
  }

  /**
   * Traduit en anglais des titres et résumés déjà rédigés en français : `maxRequests` requêtes
   * Gemini (ou Claude) au plus, puis Groq en secours. null pour les éléments non traduits (quota, échec).
   */
  async translateAll(items: TranslateInput[], maxRequests: number): Promise<(Translation | null)[]> {
    const out: (Translation | null)[] = items.map(() => null);
    if (!this.enabled) return out;
    let sent = 0;
    // Groq ne traduit que si Gemini (ou Claude) est absent ou en panne : son quota du jour sert d'abord à l'analyse.
    let groqSent = 0;
    const groqMax = maxRequests * 3;
    let primaryDown = false;
    let start = 0;
    while (start < items.length) {
      const primary: Provider | null = this.client ? "claude" : this.geminiUsable ? "gemini" : null;
      let p: Provider;
      if (primary && !primaryDown) {
        if (sent >= maxRequests) break;
        p = primary;
        sent++;
      } else if (this.groqUsable && groqSent < groqMax) {
        p = "groq";
        groqSent++;
        this.groqBudget--;
      } else break;
      const size = p === "groq" ? GROQ_TRANSLATE_BATCH_SIZE : TRANSLATE_BATCH_SIZE;
      const batch = items.slice(start, start + size);
      const user =
        "Éléments :\n\n" + batch.map((a, i) => `[${i}] Titre : ${a.title}\nRésumé : ${a.summary.slice(0, 600)}`).join("\n\n");
      const parsed = await this.attempt(p, () =>
        this.ask(p, user, TRANSLATE_SYSTEM, GEMINI_TRANSLATE_SCHEMA, TranslateSchema, TRANSLATE_SHAPE, 3000),
      );
      if (!parsed) {
        if (p !== "groq") {
          primaryDown = true;
          continue; // le même lot repart vers Groq s'il est configuré
        }
      } else {
        for (const it of parsed.items) {
          if (it.index < 0 || it.index >= batch.length) continue;
          const titleEn = it.title_en.trim().slice(0, 140);
          const summaryEn = it.summary_en.trim();
          if (titleEn && summaryEn) out[start + it.index] = { titleEn, summaryEn };
        }
      }
      start += batch.length;
    }
    return out;
  }

  /** Appelle `fn` et journalise l'échec ; null si le fournisseur n'a pas répondu correctement. */
  private async attempt<T>(p: Provider, fn: () => Promise<T>): Promise<T | null> {
    this.calls++;
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) this.log.error("[claude] clé ANTHROPIC_API_KEY refusée");
      else if (err instanceof Anthropic.RateLimitError) this.log.warn("[claude] limite de débit atteinte");
      else if (err instanceof Anthropic.APIError) this.log.warn(`[claude] erreur API ${err.status} : ${err.message}`);
      else this.log.warn(`[${p}] échec du lot : ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private ask<T extends z.ZodTypeAny>(
    p: Provider, user: string, system: string, geminiSchema: object, schema: T, shape: string, groqMaxTokens: number,
  ): Promise<z.infer<T>> {
    if (p === "claude") return this.askClaude(user, system, schema);
    if (p === "gemini") return this.askGemini(user, system, geminiSchema, schema);
    return this.askGroq(user, `${system}\n\nRéponds uniquement par un objet JSON de cette forme :\n${shape}`, schema, groqMaxTokens);
  }

  /**
   * Appel Groq (API compatible OpenAI) en mode JSON, réponse validée par zod. Les modèles sont essayés
   * dans l'ordre ; un modèle à sa limite par minute est mis au repos, un modèle à sa limite du jour est écarté.
   */
  private async askGroq<T extends z.ZodTypeAny>(user: string, system: string, schema: T, maxTokens: number): Promise<z.infer<T>> {
    const problems: string[] = [];
    for (let round = 0; round < 2; round++) {
      if (round === 1) {
        // Tous les modèles au repos : on attend le premier qui se libère, une seule fois.
        const now = Date.now();
        const next = Math.min(...this.availableGroqModels().map((m) => this.groqCooling.get(m) ?? now));
        const wait = next - now;
        if (!Number.isFinite(wait) || wait > GROQ_MAX_WAIT_MS) break;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      for (const model of this.availableGroqModels()) {
        if ((this.groqCooling.get(model) ?? 0) > Date.now()) continue;
        const wait = this.lastGroqCall + GROQ_MIN_GAP_MS - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        this.lastGroqCall = Date.now();
        const res = await fetch(GROQ_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${this.opts.groqKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            response_format: { type: "json_object" },
            temperature: 0.2,
            max_completion_tokens: maxTokens,
            ...(model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
          }),
          signal: AbortSignal.timeout(120_000),
        }).catch((err: unknown) => {
          problems.push(`${model} ${err instanceof Error ? err.name : "réseau"}`);
          return null;
        });
        if (!res) continue;
        const json = (await res.json().catch(() => null)) as GroqResponse | null;
        const msg = json?.error?.message ?? `HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) {
          this.groqDisabled = true;
          this.log.error(`[groq] clé GROQ_API_KEY refusée (${res.status}) : Groq coupé jusqu'au redémarrage`);
          throw new ProviderError(msg, true);
        }
        if (res.status === 429) {
          const retry = groqRetryMs(msg) ?? Number(res.headers.get("retry-after") ?? 60) * 1000;
          if (/per day|\(TPD\)|\(RPD\)/i.test(msg)) {
            this.groqExhausted.set(model, Date.now() + Math.max(retry, 60_000));
            this.log.warn(`[groq] limite du jour atteinte pour ${model}, de retour dans ${Math.round(retry / 60_000)} min`);
            problems.push(`${model} quota du jour`);
          } else {
            this.groqCooling.set(model, Date.now() + retry);
            problems.push(`${model} 429`);
          }
          continue;
        }
        if (!res.ok || !json) {
          // 413 (lot trop gros pour ce modèle), 400 json_validate_failed, 404 (modèle retiré), 5xx : modèle suivant.
          problems.push(`${model} ${res.status}`);
          continue;
        }
        const text = json.choices?.[0]?.message?.content ?? "";
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          problems.push(`${model} JSON illisible`);
          continue;
        }
        const parsed = schema.safeParse(data);
        if (!parsed.success) {
          problems.push(`${model} JSON non conforme`);
          continue;
        }
        if (this.groqUsed !== model) {
          this.groqUsed = model;
          this.log.info(`[groq] modèle utilisé : ${model}`);
        }
        return parsed.data;
      }
    }
    throw new ProviderError(`tous les modèles Groq indisponibles (${problems.join(", ") || "limites atteintes"})`);
  }

  private async askClaude<T extends z.ZodTypeAny>(user: string, system: string, schema: T): Promise<z.infer<T>> {
    const response = await this.client!.messages.parse({
      model: this.opts.claudeModel,
      max_tokens: 16000,
      output_config: { effort: "low", format: zodOutputFormat(schema) },
      system,
      messages: [{ role: "user", content: user }],
    });
    if (response.stop_reason === "refusal") {
      throw new ProviderError(`lot refusé (${response.stop_details?.category ?? "sans catégorie"})`);
    }
    if (!response.parsed_output) throw new ProviderError(`sortie non valide (stop_reason=${response.stop_reason})`);
    return response.parsed_output;
  }

  /** Appel REST Gemini avec sortie JSON imposée ; modèle suivant si le précédent est saturé (429/503). */
  private async askGemini<T extends z.ZodTypeAny>(user: string, system: string, geminiSchema: object, schema: T): Promise<z.infer<T>> {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: geminiSchema, temperature: 0.2, maxOutputTokens: 32768 },
    });
    const problems: string[] = [];
    // Le dernier modèle qui a répondu passe en tête : on évite de buter à chaque lot sur un modèle saturé.
    const models = this.availableGeminiModels();
    const sticky = models.find((m) => m === this.geminiSticky);
    const order = sticky ? [sticky, ...models.filter((m) => m !== sticky)] : models;
    // Deux tours : si tout est saturé, on patiente puis on réessaie une fois.
    const attempts = [...order, null, ...order];
    for (const model of attempts) {
      if (model === null) {
        await new Promise((r) => setTimeout(r, GEMINI_RETRY_PAUSE_MS));
        continue;
      }
      if ((this.exhausted.get(model) ?? 0) > Date.now()) continue; // quota épuisé au premier tour
      const wait = this.lastGeminiCall + GEMINI_MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastGeminiCall = Date.now();
      const res = await fetch(`${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": this.opts.geminiKey, "content-type": "application/json" },
        body,
        // Gemini chargé : plus de 2 min d'attente même pour une requête minuscule (mesuré le 14/12).
        signal: AbortSignal.timeout(300_000),
      });
      const json = (await res.json().catch(() => null)) as GeminiResponse | null;
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        const msg = json?.error?.message ?? `HTTP ${res.status}`;
        if (/api key|permission|unauthori|forbidden/i.test(msg) || res.status !== 400) {
          this.geminiDisabled = true;
          this.log.error(`[gemini] clé GEMINI_API_KEY refusée (${res.status}) : enrichissement coupé jusqu'au redémarrage`);
        }
        throw new ProviderError(msg, true);
      }
      if (res.status === 429 && /PerDay/i.test(JSON.stringify(json?.error ?? ""))) {
        // Quota quotidien gratuit épuisé : on écarte le modèle jusqu'à sa remise à zéro.
        const retry = Number(/"retryDelay":"(\d+)s"/.exec(JSON.stringify(json?.error ?? ""))?.[1] ?? 3600);
        this.exhausted.set(model, Date.now() + retry * 1000);
        this.log.warn(`[gemini] quota quotidien de ${model} épuisé, de retour dans ${Math.round(retry / 3600)} h`);
        problems.push(`${model} quota du jour`);
        continue;
      }
      if (res.status === 429 || res.status >= 500 || res.status === 404) {
        problems.push(`${model} ${res.status}`);
        continue; // saturé, quota du modèle épuisé ou modèle retiré : on essaie le suivant
      }
      if (!res.ok || !json) throw new ProviderError(`HTTP ${res.status}`);
      const cand = json.candidates?.[0];
      const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      if (!text) throw new ProviderError(`réponse vide (${cand?.finishReason ?? json.promptFeedback?.blockReason ?? "inconnu"})`);
      const parsed = schema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new ProviderError(`JSON non conforme : ${parsed.error.issues[0]?.message ?? ""}`);
      this.geminiSticky = model;
      if (this.geminiUsed !== (json.modelVersion ?? model)) {
        this.geminiUsed = json.modelVersion ?? model;
        this.log.info(`[gemini] modèle utilisé : ${this.geminiUsed}`);
      }
      return parsed.data;
    }
    throw new ProviderError(`tous les modèles indisponibles (${problems.join(", ")})`);
  }
}

interface GroqResponse {
  choices?: { message?: { content?: string } }[];
  error?: { message?: string };
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  modelVersion?: string;
  error?: { message?: string };
}
