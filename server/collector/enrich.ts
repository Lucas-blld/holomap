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
  /** Vrai si les valeurs viennent d'un modèle (Claude ou Gemini), faux si ce sont les valeurs par défaut. */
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
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** Écart minimal entre deux appels Gemini : le niveau gratuit limite le nombre de requêtes par minute. */
const GEMINI_MIN_GAP_MS = 4500;
/** Pause avant le second tour quand tous les modèles sont saturés (erreurs 503 souvent passagères). */
const GEMINI_RETRY_PAUSE_MS = 15_000;
/** Articles par requête Gemini : le niveau gratuit limite les requêtes (20 par jour et par modèle), pas leur taille. */
const GEMINI_BATCH_SIZE = 40;

class ProviderError extends Error {
  constructor(message: string, readonly fatal = false) {
    super(message);
  }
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
  calls = 0;
  failures = 0;
  /** Événements laissés aux règles simples à la dernière collecte, faute de quota. */
  skippedForBudget = 0;

  constructor(
    private readonly opts: EnricherOptions,
    private readonly log: Logger,
    private readonly claudeBatchSize = 20,
  ) {
    this.client = opts.anthropicKey ? new Anthropic({ apiKey: opts.anthropicKey }) : null;
  }

  /** Gemini gratuit compte les requêtes, pas les articles : des lots plus gros économisent le quota. */
  private get batchSize(): number {
    return this.provider === "gemini" ? GEMINI_BATCH_SIZE : this.claudeBatchSize;
  }

  /** Modèles Gemini encore utilisables aujourd'hui. */
  private availableGeminiModels(): string[] {
    const now = Date.now();
    return this.opts.geminiModels.filter((m) => (this.exhausted.get(m) ?? 0) <= now);
  }

  /** Fournisseur utilisé : Claude s'il a une clé, sinon Gemini, sinon aucun (règles simples). */
  get provider(): "claude" | "gemini" | null {
    if (this.client) return "claude";
    if (this.opts.geminiKey && !this.geminiDisabled) return "gemini";
    return null;
  }

  get enabled(): boolean {
    return this.provider !== null;
  }

  get label(): string {
    return this.provider === "claude" ? `Claude (${this.opts.claudeModel})` : `Gemini (${this.geminiUsed || this.opts.geminiModels[0]})`;
  }

  /**
   * Enrichit une liste d'articles par lots (un appel par lot). Ne perd jamais un article.
   * Les articles doivent arriver par ordre de priorité : avec Gemini gratuit, seuls les
   * `maxBatches` premiers lots sont envoyés ; le reste garde les règles simples.
   */
  async enrichAll(items: EnrichInput[], maxBatches = Infinity): Promise<Enriched[]> {
    const out: Enriched[] = items.map(defaultEnrichment);
    this.skippedForBudget = 0;
    if (!this.enabled) return out;
    const limit = this.provider === "gemini" ? Math.min(maxBatches, this.opts.geminiMaxRequestsPerRun ?? Infinity) : maxBatches;
    let sent = 0;
    for (let start = 0; start < items.length; start += this.batchSize) {
      if (!this.enabled) break; // clé refusée en cours de route
      if (sent >= limit || (this.provider === "gemini" && this.availableGeminiModels().length === 0)) {
        this.skippedForBudget = items.length - start;
        break;
      }
      sent++;
      const batch = items.slice(start, start + this.batchSize);
      const res = await this.enrichBatch(batch);
      res.forEach((r, i) => {
        if (r) out[start + i] = r;
      });
    }
    return out;
  }

  private async enrichBatch(batch: EnrichInput[]): Promise<(Enriched | null)[]> {
    const lines = batch.map((a, i) => {
      const parts = [`[${i}] Source : ${a.sourceName}`, `Titre : ${a.title}`];
      if (a.publishedAt) parts.push(`Parution : ${frenchDay(a.publishedAt)}`);
      if (a.description) parts.push(`Chapeau : ${a.description.slice(0, 600)}`);
      if (a.placeHint) parts.push(`Lieu indiqué par la source : ${a.placeHint}`);
      return parts.join("\n");
    });
    const user = `Articles :\n\n${lines.join("\n\n")}`;
    const tag = this.provider === "claude" ? "[claude]" : "[gemini]";
    this.calls++;
    try {
      const parsed = this.provider === "claude" ? await this.askClaude(user) : await this.askGemini(user);
      const result: (Enriched | null)[] = batch.map(() => null);
      for (const it of parsed.items) {
        if (it.index < 0 || it.index >= batch.length) continue;
        const sev = Math.min(5, Math.max(1, Math.round(it.severity))) as Severity;
        const iso = /^[A-Za-z]{2}$/.test(it.country_iso.trim()) ? it.country_iso.trim().toUpperCase() : "";
        const src = batch[it.index]!;
        result[it.index] = {
          eventDate: validEventDate(it.event_date, src.publishedAt),
          titleFr: it.title_fr.trim().slice(0, 140) || batch[it.index]!.title,
          summaryFr: it.summary_fr.trim() || defaultEnrichment(batch[it.index]!).summaryFr,
          titleEn: it.title_en.trim().slice(0, 140) || batch[it.index]!.title,
          summaryEn: it.summary_en.trim() || defaultEnrichment(batch[it.index]!).summaryEn,
          category: it.category,
          severity: sev,
          place: it.place.trim(),
          country: iso,
          fromClaude: true,
        };
      }
      return result;
    } catch (err) {
      this.failures++;
      if (err instanceof Anthropic.AuthenticationError) this.log.error("[claude] clé ANTHROPIC_API_KEY refusée");
      else if (err instanceof Anthropic.RateLimitError) this.log.warn("[claude] limite de débit atteinte");
      else if (err instanceof Anthropic.APIError) this.log.warn(`[claude] erreur API ${err.status} : ${err.message}`);
      else this.log.warn(`${tag} échec du lot : ${err instanceof Error ? err.message : String(err)}`);
      return batch.map(() => null);
    }
  }

  private async askClaude(user: string): Promise<Batch> {
    const response = await this.client!.messages.parse({
      model: this.opts.claudeModel,
      max_tokens: 16000,
      output_config: { effort: "low", format: zodOutputFormat(BatchSchema) },
      system: SYSTEM,
      messages: [{ role: "user", content: user }],
    });
    if (response.stop_reason === "refusal") {
      throw new ProviderError(`lot refusé (${response.stop_details?.category ?? "sans catégorie"})`);
    }
    if (!response.parsed_output) throw new ProviderError(`sortie non valide (stop_reason=${response.stop_reason})`);
    return response.parsed_output;
  }

  /** Appel REST Gemini avec sortie JSON imposée ; modèle suivant si le précédent est saturé (429/503). */
  private async askGemini(user: string): Promise<Batch> {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: GEMINI_SCHEMA, temperature: 0.2, maxOutputTokens: 32768 },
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
      const parsed = BatchSchema.safeParse(JSON.parse(text));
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

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  modelVersion?: string;
  error?: { message?: string };
}
