/**
 * Exécution horaire sur GitHub Actions : une collecte, puis export des données en JSON
 * pour le site statique (GitHub Pages). Aucun serveur ne tourne en permanence.
 *
 *   npx tsx scripts/github-run.ts            collecte + export vers dist/data
 *   npx tsx scripts/github-run.ts --no-collect   export seul (+ indice GPR), sans collecte d'actualité
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../server/config";
import { Repo, openDb } from "../server/db";
import { Collector } from "../server/collector";
import { loadFocus } from "../server/focus";
import { loadGpr, refreshGpr } from "../server/gpr";
import { loadUcdp, refreshUcdp } from "../server/ucdp";
import type { FocusRegion } from "../shared/types";

const outDir = path.resolve(process.env.EXPORT_DIR ?? "dist/data");
const collect = !process.argv.includes("--no-collect");

const log = {
  info: (m: string) => console.log(`${new Date().toISOString()} ${m}`),
  warn: (m: string) => console.warn(`${new Date().toISOString()} ${m}`),
  error: (m: string) => console.error(`${new Date().toISOString()} ${m}`),
};

const repo = new Repo(openDb(config.dbPath));
repo.closeDanglingRuns();
repo.deleteDemo();
const collector = new Collector(repo, config, log);

let ok = true;
if (collect) {
  log.info(`Fonctions : IA ${collector.features.claude ? collector.aiLabel : "désactivée"}, YouTube ${collector.features.youtube ? "oui" : "non"}, NewsAPI ${collector.features.newsapi ? "oui" : "non"}`);
  try {
    ok = (await collector.run()).ok;
  } catch (err) {
    ok = false;
    log.error(`[collect] ${String(err)}`);
  }
}

// Indice de risque géopolitique : vérifié à chaque exécution, retéléchargé seulement s'il a changé.
await refreshGpr(repo, log);
// Violence armée réelle (UCDP) : une nouvelle version par mois, vérifiée au plus toutes les 12 h.
await refreshUcdp(repo, log);

// Export : 7 jours d'événements (ce que le client charge), alertes, état, région suivie.
fs.mkdirSync(outDir, { recursive: true });
const write = (name: string, data: unknown): void => {
  const file = path.join(outDir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(data));
  log.info(`export ${name}.json : ${(fs.statSync(file).size / 1024).toFixed(0)} Ko`);
};
const events = repo.listSince(new Date(Date.now() - 7 * 24 * 3600_000).toISOString(), 5000);
write("events", events);
write("alerts", repo.latestAlerts(50));
write("health", repo.health(collector.sources.filter((s) => s.enabled()).map((s) => s.name), collector.features));
const f = loadFocus(config.configDir);
write("gpr", loadGpr(repo));
write("ucdp", loadUcdp(repo));
write("focus", f ? ({ name: f.name, nameEn: f.nameEn, bbox: f.bbox, view: f.view } satisfies FocusRegion) : null);
log.info(`${events.length} événement(s) exporté(s)`);

// Base sauvegardée entre deux exécutions : tout doit être dans le fichier principal, pas dans le journal WAL.
repo.db.pragma("wal_checkpoint(TRUNCATE)");
repo.db.close();
process.exit(ok ? 0 : 1);
