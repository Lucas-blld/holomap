import cron from "node-cron";
import { config } from "./config";
import { Repo, openDb } from "./db";
import { buildApp } from "./app";
import { Collector } from "./collector";
import { loadFocus } from "./focus";
import { loadGpr, refreshGpr } from "./gpr";
import { loadUcdp, refreshUcdp } from "./ucdp";

const repo = new Repo(openDb(config.dbPath));
// Ce qui est déjà en base au démarrage ne déclenche pas de rafale d'alertes.
repo.markAllBroadcast();
repo.closeDanglingRuns();
// Plus aucune donnée fictive : les anciens événements de démonstration sont purgés au démarrage.
const purged = repo.deleteDemo();
if (purged) console.log(`${purged} événement(s) de démonstration supprimé(s)`);

const logger = {
  info: (m: string) => console.log(`${new Date().toISOString()} ${m}`),
  warn: (m: string) => console.warn(`${new Date().toISOString()} ${m}`),
  error: (m: string) => console.error(`${new Date().toISOString()} ${m}`),
};
const collector = new Collector(repo, config, logger);
const health = () => repo.health(collector.sources.filter((s) => s.enabled()).map((s) => s.name), collector.features);

const { app, broadcaster, pump } = await buildApp({
  repo,
  health,
  // --prod (npm run prod) : le serveur sert aussi le front compilé, sur un seul port (utile pour le partage).
  staticDir: process.env.NODE_ENV === "production" || process.argv.includes("--prod") ? "dist" : undefined,
  focus: loadFocus(config.configDir),
  gpr: () => loadGpr(repo),
  ucdp: () => loadUcdp(repo),
});

setInterval(pump, 1500);
setInterval(() => broadcaster.heartbeat(), 25000);
setInterval(() => broadcaster.send({ type: "health", health: health() }), 60000);

async function collect(): Promise<void> {
  try {
    await collector.run();
  } catch (err) {
    logger.error(`[collect] ${String(err)}`);
  }
  await refreshGpr(repo, logger);
  await refreshUcdp(repo, logger);
  pump();
  broadcaster.send({ type: "health", health: health() });
}

if (config.collectEnabled) cron.schedule(config.collectCron, () => void collect());

const host = process.env.HOST ?? "127.0.0.1";
await app.listen({ port: config.port, host });
logger.info(
  `HOLOMAP API sur http://${host}:${config.port} · ${config.collectEnabled ? `collecte « ${config.collectCron} »` : "collecte désactivée (COLLECT_ENABLED=false)"}`,
);
logger.info(
  `Fonctions : IA ${collector.features.claude ? collector.aiLabel : "désactivée (règles simples)"}, YouTube ${collector.features.youtube ? "activé" : "désactivé"}, NewsAPI ${collector.features.newsapi ? "activée" : "désactivée"}`,
);
if (config.collectEnabled && config.collectOnStart) void collect();
// Indice GPR et violence réelle (UCDP) : requêtes légères, sans clé ni quota, même quand la collecte est coupée.
else void refreshGpr(repo, logger).then(() => refreshUcdp(repo, logger));

const shutdown = async (): Promise<void> => {
  await app.close();
  repo.db.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
