import "dotenv/config";
import path from "node:path";

const str = (name: string, fallback = ""): string => (process.env[name] ?? fallback).trim();
const num = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const bool = (name: string, fallback: boolean): boolean => {
  const v = process.env[name]?.trim().toLowerCase();
  if (v === undefined || v === "") return fallback;
  return v === "true" || v === "1" || v === "yes";
};

export const config = {
  port: num("API_PORT", 8787),
  dbPath: path.resolve(str("DB_PATH", "./data/holomap.db")),
  // false : le serveur ne collecte plus du tout (la collecte tourne ailleurs, p. ex. sur GitHub Actions).
  collectEnabled: bool("COLLECT_ENABLED", true),
  collectOnStart: bool("COLLECT_ON_START", true),
  collectCron: str("COLLECT_CRON", "0 * * * *"),
  maxArticlesPerRun: num("MAX_ARTICLES_PER_RUN", 120),
  anthropicKey: str("ANTHROPIC_API_KEY"),
  claudeModel: str("CLAUDE_MODEL", "claude-haiku-5-5"),
  geminiKey: str("GEMINI_API_KEY"),
  // Liste séparée par des virgules : le modèle suivant prend le relais si le premier est saturé.
  // Chaque modèle a son propre quota gratuit (20 requêtes par jour) : plusieurs modèles = plus de budget.
  geminiModels: str(
    "GEMINI_MODELS",
    "gemini-flash-latest,gemini-3.8-flash,gemini-3.7-flash,gemini-3-flash-preview,gemini-flash-lite-latest,gemini-3.1-flash-lite",
  )
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
  // 3 requêtes de 40 articles par collecte horaire ≈ 72 requêtes par jour, sous le total gratuit des modèles.
  geminiMaxRequestsPerRun: num("GEMINI_MAX_REQUESTS_PER_RUN", 3),
  // Groq (gratuit, sans carte) : secours de Gemini. Chaque modèle a ses propres limites gratuites.
  groqKey: str("GROQ_API_KEY"),
  groqModels: str("GROQ_MODELS", "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
  // Requêtes Groq (8 articles chacune) au plus par collecte : nouveaux articles, puis rattrapage.
  groqMaxRequestsPerRun: num("GROQ_MAX_REQUESTS_PER_RUN", 14),
  // Requêtes de traduction (100 anciens événements chacune) par collecte, en plus de l'analyse.
  translateRequestsPerRun: num("TRANSLATE_REQUESTS_PER_RUN", 1),
  youtubeKey: str("YOUTUBE_API_KEY"),
  newsapiKey: str("NEWSAPI_KEY"),
  nominatimUserAgent: str("NOMINATIM_USER_AGENT", "HOLOMAP/1.0 (globe d'actualite personnel, usage local)"),
  configDir: path.resolve("config"),
};

export type Config = typeof config;
