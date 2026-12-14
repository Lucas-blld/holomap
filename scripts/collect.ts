import { config } from "../server/config";
import { Repo, openDb } from "../server/db";
import { Collector } from "../server/collector";

/** Force une collecte à la main. Si le serveur tourne, il diffusera les nouveaux événements. */
const repo = new Repo(openDb(config.dbPath));
const collector = new Collector(repo, config, console);
const r = await collector.run();
console.log(JSON.stringify({ ...r, features: collector.features }, null, 2));
repo.db.close();
process.exit(r.ok ? 0 : 1);
