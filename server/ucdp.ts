/**
 * Violence armée réelle : jeu de données mensuel « UCDP Candidate » de l'université d'Uppsala
 * (https://ucdp.uu.se/downloads/, licence CC BY). Chaque événement est un affrontement, une frappe ou une
 * violence contre des civils, vérifié, daté, localisé, avec une estimation du nombre de morts.
 *
 * Chaque version mensuelle (environ 2 Mo) n'est téléchargée qu'une fois ; seuls les totaux par mois et
 * par pays sont gardés en base. Vérification de nouvelle version au plus toutes les 12 h.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import * as XLSX from "xlsx";
import type { UcdpData } from "../shared/types";
import { findCountry, loadCountries, type Country } from "../shared/countryShapes";
import type { Repo } from "./db";

const PAGE = "https://ucdp.uu.se/downloads/";
const FILE = (v: Version): string => `https://ucdp.uu.se/downloads/candidateged/GEDEvent_v${v.yy}_0_${v.m}.csv`;
const CHECK_EVERY_MS = 12 * 3600_000;
const KEEP_MONTHS = 6;
const KEY_DATA = "ucdp:data";
const KEY_AGG = "ucdp:agg";
const UA = { "User-Agent": "HOLOMAP/1.0 (globe d'actualité)" };

interface Version {
  yy: number;
  m: number;
}
/** Totaux bruts : mois → pays → [événements, morts, dont civils]. */
interface Agg {
  checkedAt: string;
  files: string[];
  byMonth: Record<string, Record<string, [number, number, number]>>;
}

let shapes: Country[] | null = null;
function countryShapes(): Country[] {
  if (!shapes) {
    const req = createRequire(import.meta.url);
    shapes = loadCountries(JSON.parse(fs.readFileSync(req.resolve("world-atlas/countries-110m.json"), "utf8")));
  }
  return shapes;
}

/** Noms de pays UCDP qui ne correspondent pas aux noms anglais usuels. */
const NAME_FIX: Record<string, string> = {
  "DR Congo (Zaire)": "CD", Congo: "CG", "Russia (Soviet Union)": "RU", "Ivory Coast": "CI", Turkey: "TR",
  "Cambodia (Kampuchea)": "KH", "Bosnia-Herzegovina": "BA", "Serbia (Yugoslavia)": "RS", "Myanmar (Burma)": "MM",
  "Zimbabwe (Rhodesia)": "ZW", "Madagascar (Malagasy)": "MG", "Burkina Faso (Upper Volta)": "BF", "Yemen (North Yemen)": "YE",
  "Kingdom of eSwatini (Swaziland)": "SZ", "Vietnam (North Vietnam)": "VN", "Macedonia, FYR": "MK", "Iran": "IR",
};
let byName: Map<string, string> | null = null;
function codeFromName(name: string): string {
  if (NAME_FIX[name]) return NAME_FIX[name]!;
  if (!byName) {
    byName = new Map();
    const dn = new Intl.DisplayNames("en", { type: "region" });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        try {
          const n = dn.of(code);
          if (n && n !== code) byName.set(n.toLowerCase(), code);
        } catch {
          /* code inexistant */
        }
      }
  }
  return byName.get(name.replace(/\s*\(.*\)$/, "").toLowerCase()) ?? "";
}

/** Pays d'un événement : d'après ses coordonnées (comme sur le globe), sinon d'après son nom. */
export function ucdpCountry(lat: number, lon: number, name: string): string {
  const c = countryShapes();
  const k = Number.isFinite(lat) && Number.isFinite(lon) ? findCountry(c, lat, lon) : -1;
  return (k >= 0 ? c[k]!.code : "") || codeFromName(name) || "??";
}

/** Additionne un fichier mensuel (CSV) aux totaux, par mois de l'événement et par pays. */
export function aggregateCsv(csv: string, into: Agg["byMonth"]): number {
  const wb = XLSX.read(csv, { type: "string", raw: true });
  const sheet = wb.SheetNames[0];
  if (!sheet) return 0;
  const rows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets[sheet]!, { raw: false, defval: "" });
  let n = 0;
  for (const r of rows) {
    const month = String(r.date_start ?? "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const code = ucdpCountry(Number(r.latitude), Number(r.longitude), String(r.country ?? ""));
    const m = (into[month] ??= {});
    const t = (m[code] ??= [0, 0, 0]);
    t[0] += 1;
    t[1] += Number(r.best) || 0;
    t[2] += Number(r.deaths_civilians) || 0;
    n++;
  }
  if (!n) throw new Error("UCDP : aucune ligne lisible (colonnes date_start/best introuvables ?)");
  return n;
}

/** Dernière version mensuelle annoncée sur la page de téléchargement. */
async function latestVersion(): Promise<Version> {
  const res = await fetch(PAGE, { headers: UA, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`page UCDP → HTTP ${res.status}`);
  const html = await res.text();
  const all = [...html.matchAll(/candidateged\/GEDEvent_v(\d+)_0_(\d+)\.csv/gi)].map((m) => ({ yy: Number(m[1]), m: Number(m[2]) }));
  if (!all.length) throw new Error("page UCDP : aucun fichier mensuel trouvé");
  return all.reduce((a, b) => (b.yy * 100 + b.m > a.yy * 100 + a.m ? b : a));
}

const prev = (v: Version): Version => (v.m > 1 ? { yy: v.yy, m: v.m - 1 } : { yy: v.yy - 1, m: 12 });
const label = (v: Version): string => `${v.yy}.0.${v.m}`;
const monthOf = (v: Version): string => `20${String(v.yy).padStart(2, "0")}-${String(v.m).padStart(2, "0")}`;

/** Données prêtes pour l'interface : les KEEP_MONTHS mois qui finissent au mois de la dernière version. */
export function buildUcdp(agg: Agg, latest: Version, fetchedAt: string): UcdpData {
  const versions: Version[] = [latest];
  while (versions.length < KEEP_MONTHS) versions.unshift(prev(versions[0]!));
  const months = versions.map(monthOf);
  const zeros = (): { events: number[]; deaths: number[]; civilians: number[] } => ({
    events: months.map(() => 0),
    deaths: months.map(() => 0),
    civilians: months.map(() => 0),
  });
  const world = zeros();
  const countries: UcdpData["countries"] = {};
  months.forEach((mo, i) => {
    for (const [code, [e, d, c]] of Object.entries(agg.byMonth[mo] ?? {})) {
      world.events[i]! += e;
      world.deaths[i]! += d;
      world.civilians[i]! += c;
      if (code === "??") continue;
      const t = (countries[code] ??= zeros());
      t.events[i] = e;
      t.deaths[i] = d;
      t.civilians[i] = c;
    }
  });
  return { fetchedAt, release: label(latest), months, world, countries };
}

export function loadUcdp(repo: Repo): UcdpData | null {
  return repo.kvGet<UcdpData>(KEY_DATA);
}

/** Récupère les nouvelles versions mensuelles. Ne lève jamais d'exception : en cas d'échec, l'existant reste. */
export async function refreshUcdp(repo: Repo, log: { info(m: string): void; warn(m: string): void }): Promise<void> {
  const agg = repo.kvGet<Agg>(KEY_AGG) ?? { checkedAt: "", files: [], byMonth: {} };
  if (loadUcdp(repo) && Date.now() - new Date(agg.checkedAt).getTime() < CHECK_EVERY_MS) return;
  try {
    const latest = await latestVersion();
    const wanted: Version[] = [latest];
    while (wanted.length < KEEP_MONTHS) wanted.unshift(prev(wanted[0]!));
    let added = 0;
    for (const v of wanted) {
      if (agg.files.includes(label(v))) continue;
      const res = await fetch(FILE(v), { headers: UA, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) {
        log.warn(`[ucdp] version ${label(v)} indisponible (HTTP ${res.status})`);
        continue;
      }
      added += aggregateCsv(await res.text(), agg.byMonth);
      agg.files.push(label(v));
    }
    // On ne garde que les mois utiles (plus un peu de marge pour les ajouts tardifs).
    const oldest = monthOf(wanted[0]!);
    for (const mo of Object.keys(agg.byMonth)) if (mo < oldest) delete agg.byMonth[mo];
    agg.files = agg.files.filter((f) => wanted.some((v) => label(v) === f));
    agg.checkedAt = new Date().toISOString();
    repo.kvSet(KEY_AGG, agg);
    const data = buildUcdp(agg, latest, agg.checkedAt);
    repo.kvSet(KEY_DATA, data);
    if (added) {
      const i = data.months.length - 1;
      log.info(`[ucdp] version ${data.release} : ${added} événement(s) ajouté(s) ; ${data.months[i]} : ${data.world.deaths[i]} mort(s) dans le monde`);
    }
  } catch (err) {
    log.warn(`[ucdp] mise à jour impossible : ${String(err)}`);
  }
}
