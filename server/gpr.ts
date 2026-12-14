/**
 * Indice de risque géopolitique (GPR) de Caldara et Iacoviello, https://www.matteoiacoviello.com/gpr.htm
 * (licence Creative Commons BY : auteurs et source cités dans l'interface).
 *
 * Fichiers Excel publiés par les auteurs : quotidien (mis à jour le lundi) et mensuel par pays (début de mois).
 * Requêtes conditionnelles (If-Modified-Since / ETag) et au plus une vérification toutes les 6 h :
 * le site n'est presque jamais retéléchargé.
 */
import * as XLSX from "xlsx";
import type { GprCountry, GprData, GprDay } from "../shared/types";
import type { Repo } from "./db";

const BASE = "https://www.matteoiacoviello.com/gpr_files/";
const FILES = { daily: "data_gpr_daily_recent.xls", monthly: "data_gpr_export.xls" } as const;
const CHECK_EVERY_MS = 6 * 3600_000;
const KEY_DATA = "gpr:data";
const KEY_HTTP = "gpr:http";

/** Codes ISO-3 des colonnes GPRC_xxx → ISO-2 (ceux des événements). */
const ISO3_TO_2: Record<string, string> = {
  ARG: "AR", AUS: "AU", BEL: "BE", BRA: "BR", CAN: "CA", CHE: "CH", CHL: "CL", CHN: "CN", COL: "CO",
  DEU: "DE", DNK: "DK", EGY: "EG", ESP: "ES", FIN: "FI", FRA: "FR", GBR: "GB", HKG: "HK", HUN: "HU",
  IDN: "ID", IND: "IN", ISR: "IL", ITA: "IT", JPN: "JP", KOR: "KR", MEX: "MX", MYS: "MY", NLD: "NL",
  NOR: "NO", PER: "PE", PHL: "PH", POL: "PL", PRT: "PT", RUS: "RU", SAU: "SA", SWE: "SE", THA: "TH",
  TUN: "TN", TUR: "TR", TWN: "TW", UKR: "UA", USA: "US", VEN: "VE", VNM: "VN", ZAF: "ZA",
};

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r1 = (v: number): number => Math.round(v * 10) / 10;
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

/** Date Excel (nombre de jours depuis le 30/12/1899) → AAAA-MM-JJ. */
function excelDate(n: number): string {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400_000).toISOString().slice(0, 10);
}

function rows(buf: Buffer): Row[] {
  const wb = XLSX.read(buf, { type: "buffer" });
  const sheet = wb.SheetNames[0];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json<Row>(wb.Sheets[sheet]!, { raw: true, defval: null });
}

/** Fichier quotidien : DAY (AAAAMMJJ), GPRD, GPRD_THREAT, GPRD_ACT, GPRD_MA7, GPRD_MA30. */
export function parseDaily(buf: Buffer, keepDays = 365): GprDay[] {
  const out: GprDay[] = [];
  for (const r of rows(buf)) {
    const day = String(r.DAY ?? "");
    const gpr = num(r.GPRD);
    if (!/^\d{8}$/.test(day) || gpr === null) continue;
    out.push({
      date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`,
      gpr: r1(gpr),
      threat: r1(num(r.GPRD_THREAT) ?? 0),
      act: r1(num(r.GPRD_ACT) ?? 0),
      ma7: r1(num(r.GPRD_MA7) ?? gpr),
      ma30: r1(num(r.GPRD_MA30) ?? gpr),
    });
  }
  if (!out.length) throw new Error("GPR quotidien : colonnes DAY/GPRD introuvables");
  out.sort((a, b) => a.date.localeCompare(b.date));
  return out.slice(-keepDays);
}

/** Fichier mensuel : month (date Excel) et une colonne GPRC_xxx par pays (part des articles, en %). */
export function parseMonthly(buf: Buffer): Record<string, GprCountry> {
  const data = rows(buf)
    .map((r) => ({ r, n: num(r.month) }))
    .filter((x): x is { r: Row; n: number } => x.n !== null && x.n > 10000) // la ligne 1 décrit les colonnes
    .map(({ r, n }) => ({ r, month: excelDate(n).slice(0, 7) }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const out: Record<string, GprCountry> = {};
  for (const [iso3, iso2] of Object.entries(ISO3_TO_2)) {
    const series = data
      .map(({ r, month }) => ({ month, v: num(r[`GPRC_${iso3}`]) }))
      .filter((x): x is { month: string; v: number } => x.v !== null);
    if (!series.length) continue;
    const base = series.filter((x) => x.month >= "1985-01" && x.month <= "2019-12");
    const avg = base.reduce((s, x) => s + x.v, 0) / Math.max(1, base.length);
    const last = series[series.length - 1]!;
    out[iso2] = { month: last.month, share: r3(last.v), avg: r3(avg), recent: series.slice(-24).map((x) => r3(x.v)) };
  }
  if (!Object.keys(out).length) throw new Error("GPR mensuel : colonnes GPRC_xxx introuvables");
  return out;
}

interface HttpMeta {
  checkedAt: string;
  files: Record<string, { lastModified?: string; etag?: string }>;
}

/** Télécharge un fichier s'il a changé depuis la dernière fois ; null s'il est identique (HTTP 304). */
async function download(name: string, meta: HttpMeta): Promise<Buffer | null> {
  const prev = meta.files[name] ?? {};
  const headers: Record<string, string> = { "User-Agent": "HOLOMAP/1.0 (globe d'actualité)" };
  if (prev.lastModified) headers["If-Modified-Since"] = prev.lastModified;
  if (prev.etag) headers["If-None-Match"] = prev.etag;
  const res = await fetch(BASE + name, { headers, signal: AbortSignal.timeout(60_000) });
  if (res.status === 304) return null;
  if (!res.ok) throw new Error(`${name} → HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  meta.files[name] = { lastModified: res.headers.get("last-modified") ?? undefined, etag: res.headers.get("etag") ?? undefined };
  return buf;
}

export function loadGpr(repo: Repo): GprData | null {
  return repo.kvGet<GprData>(KEY_DATA);
}

/**
 * Met à jour l'indice en base si les fichiers des auteurs ont changé. Ne lève jamais d'exception :
 * en cas d'échec, l'indice précédent reste affiché.
 */
export async function refreshGpr(repo: Repo, log: { info(m: string): void; warn(m: string): void }, force = false): Promise<void> {
  const meta = repo.kvGet<HttpMeta>(KEY_HTTP) ?? { checkedAt: "", files: {} };
  const current = loadGpr(repo);
  if (!force && current && Date.now() - new Date(meta.checkedAt).getTime() < CHECK_EVERY_MS) return;
  try {
    const [d, m] = [await download(FILES.daily, meta), await download(FILES.monthly, meta)];
    // Un fichier inchangé (304) mais pas encore en base : on force son téléchargement.
    const daily = d ? parseDaily(d) : current?.daily;
    const countries = m ? parseMonthly(m) : current?.countries;
    if (!daily || !countries) {
      repo.kvSet(KEY_HTTP, { checkedAt: "", files: {} });
      if (!force) return refreshGpr(repo, log, true);
      throw new Error("données incomplètes");
    }
    meta.checkedAt = new Date().toISOString();
    repo.kvSet(KEY_HTTP, meta);
    if (d || m) {
      repo.kvSet(KEY_DATA, { fetchedAt: meta.checkedAt, daily, countries } satisfies GprData);
      log.info(`[gpr] indice mis à jour : ${daily.at(-1)?.date} (${daily.at(-1)?.ma7} sur 7 j), ${Object.keys(countries).length} pays`);
    }
  } catch (err) {
    log.warn(`[gpr] mise à jour impossible : ${String(err)}`);
  }
}
