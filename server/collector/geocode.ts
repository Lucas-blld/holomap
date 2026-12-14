import type { Repo } from "../db";
import type { Logger } from "./types";
import { fold } from "./severity";
import { sleep } from "./retry";

export interface GeoResult {
  lat: number;
  lon: number;
  country: string;
  display: string;
}

/**
 * Géocodage via Nominatim (OpenStreetMap).
 * Politique d'usage : 1 requête par seconde au maximum, User-Agent explicite, résultats mis en cache.
 * https://operations.osmfoundation.org/policies/nominatim/
 */
export class Geocoder {
  private chain: Promise<unknown> = Promise.resolve();
  private lastCall = 0;
  requests = 0;

  constructor(
    private readonly repo: Repo,
    private readonly userAgent: string,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async geocode(query: string): Promise<GeoResult | null> {
    const q = query.trim();
    if (q.length < 2) return null;
    // Un nom de pays seul est cherché comme pays (sinon « Somalia » peut donner une région d'Éthiopie).
    const asCountry = COUNTRY_NAMES.has(q.toLowerCase());
    const key = asCountry ? `country:${q}` : q;
    const cached = this.repo.geocacheGet(key);
    if (cached) {
      return cached.lat !== null && cached.lon !== null
        ? { lat: cached.lat, lon: cached.lon, country: cached.country ?? "", display: cached.display ?? q }
        : null;
    }
    // File d'attente : une requête à la fois, espacées d'au moins 1,1 s.
    const run = this.chain.then(async () => {
      const wait = this.lastCall + 1100 - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();
      return this.request(q, key, asCountry);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async request(q: string, key: string, asCountry: boolean): Promise<GeoResult | null> {
    this.requests++;
    const params = new URLSearchParams({ q, format: "jsonv2", limit: "1", addressdetails: "1", "accept-language": "fr" });
    if (asCountry) params.set("featureType", "country");
    try {
      const res = await this.fetchImpl(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { "User-Agent": this.userAgent },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = (await res.json()) as { lat: string; lon: string; display_name: string; address?: { country_code?: string } }[];
      const hit = list[0];
      const value = hit
        ? { lat: Number(hit.lat), lon: Number(hit.lon), country: (hit.address?.country_code ?? "").toUpperCase(), display: hit.display_name }
        : null;
      this.repo.geocacheSet(key, value ?? { lat: null, lon: null, country: null, display: null });
      return value;
    } catch (err) {
      // Erreur réseau : on ne met pas en cache, on réessaiera à la prochaine collecte.
      this.log.warn(`[geocode] « ${q} » : ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }
}

/**
 * Repli sans Claude : cherche un nom de pays ou de grande ville dans le titre.
 * La liste est volontairement courte ; Nominatim fait le reste.
 */
const PLACES = [
  "Afghanistan", "Albania", "Algeria", "Angola", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan", "Bangladesh",
  "Belarus", "Belgium", "Bolivia", "Bosnia", "Brazil", "Bulgaria", "Burkina Faso", "Cambodia", "Cameroon", "Canada", "Chad",
  "Chile", "China", "Colombia", "Congo", "Costa Rica", "Croatia", "Cuba", "Cyprus", "Czech Republic", "Denmark", "Ecuador",
  "Egypt", "El Salvador", "Eritrea", "Estonia", "Ethiopia", "Finland", "France", "Gaza", "Georgia", "Germany", "Ghana",
  "Greece", "Greenland", "Guatemala", "Haiti", "Honduras", "Hungary", "Iceland", "India", "Indonesia", "Iran", "Iraq",
  "Ireland", "Israel", "Italy", "Jamaica", "Japan", "Jordan", "Kazakhstan", "Kenya", "Kosovo", "Kuwait", "Kyrgyzstan",
  "Laos", "Latvia", "Lebanon", "Libya", "Lithuania", "Madagascar", "Malawi", "Malaysia", "Mali", "Mexico", "Moldova",
  "Mongolia", "Morocco", "Mozambique", "Myanmar", "Nepal", "Netherlands", "New Zealand", "Nicaragua", "Niger", "Nigeria",
  "North Korea", "Norway", "Pakistan", "Panama", "Paraguay", "Peru", "Philippines", "Poland", "Portugal", "Qatar",
  "Romania", "Russia", "Rwanda", "Saudi Arabia", "Senegal", "Serbia", "Sierra Leone", "Singapore", "Slovakia", "Slovenia",
  "Somalia", "South Africa", "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Sweden", "Switzerland", "Syria",
  "Taiwan", "Tajikistan", "Tanzania", "Thailand", "Tunisia", "Turkey", "Turkmenistan", "Uganda", "Ukraine",
  "United Arab Emirates", "United Kingdom", "Uruguay", "Uzbekistan", "Venezuela", "Vietnam", "West Bank", "Yemen", "Zambia",
  "Zimbabwe", "Beijing", "Berlin", "Brussels", "Cairo", "Delhi", "Dubai", "Geneva", "Hong Kong", "Istanbul", "Jakarta",
  "Jerusalem", "Kabul", "Kyiv", "Kiev", "Lagos", "London", "Los Angeles", "Madrid", "Manila", "Mexico City", "Moscow",
  "Mumbai", "Nairobi", "New York", "Paris", "Rome", "Seoul", "Shanghai", "Sydney", "Tehran", "Tokyo", "Toronto",
  "Washington", "Khartoum", "Tripoli", "Baghdad", "Damascus", "Beirut", "Caracas", "Bogota", "Lima", "Santiago",
  "Buenos Aires", "Sao Paulo", "Rio de Janeiro", "Johannesburg", "Addis Ababa", "Kinshasa", "Karachi", "Dhaka",
  "Bangkok", "Hanoi", "Taipei", "Pyongyang", "California", "Texas", "Florida", "Alaska", "Hawaii", "Kashmir", "Crimea",
  "Donbas", "Darfur", "Sahel", "Tigray",
  // Moyen-Orient : villes et lieux souvent cités dans les frappes et combats.
  "Riyadh", "Jeddah", "Sanaa", "Aden", "Hodeidah", "Marib", "Tel Aviv", "Haifa", "Eilat", "Ramallah", "Jenin", "Nablus",
  "Hebron", "Rafah", "Khan Younis", "Gaza City", "Deir al-Balah", "Golan Heights", "Tyre", "Sidon", "Aleppo", "Idlib", "Homs",
  "Latakia", "Mosul", "Erbil", "Basra", "Kirkuk", "Amman", "Doha", "Abu Dhabi", "Isfahan", "Tabriz", "Bandar Abbas",
  "Strait of Hormuz", "Red Sea", "Gulf of Aden",
];
/** Noms français (sans accents) → nom anglais utilisé pour le géocodage. */
const FR_PLACES: Record<string, string> = {
  // Moyen-Orient
  liban: "Lebanon", syrie: "Syria", irak: "Iraq", "arabie saoudite": "Saudi Arabia", jordanie: "Jordan", egypte: "Egypt",
  turquie: "Turkey", cisjordanie: "West Bank", "bande de gaza": "Gaza", "emirats arabes unis": "United Arab Emirates",
  koweit: "Kuwait", bahrein: "Bahrain", chypre: "Cyprus", teheran: "Tehran", beyrouth: "Beirut", damas: "Damascus",
  bagdad: "Baghdad", "le caire": "Cairo", riyad: "Riyadh", djeddah: "Jeddah", "tel-aviv": "Tel Aviv", naplouse: "Nablus",
  alep: "Aleppo", mossoul: "Mosul", bassora: "Basra", ispahan: "Isfahan", "plateau du golan": "Golan Heights", golan: "Golan Heights",
  "detroit d'ormuz": "Strait of Hormuz", ormuz: "Strait of Hormuz", "mer rouge": "Red Sea", "golfe d'aden": "Gulf of Aden",
  // Reste du monde
  russie: "Russia", allemagne: "Germany", "royaume-uni": "United Kingdom", "etats-unis": "United States", chine: "China",
  inde: "India", japon: "Japan", "coree du sud": "South Korea", "coree du nord": "North Korea", espagne: "Spain",
  italie: "Italy", pologne: "Poland", grece: "Greece", mexique: "Mexico", bresil: "Brazil", argentine: "Argentina",
  colombie: "Colombia", algerie: "Algeria", maroc: "Morocco", tunisie: "Tunisia", libye: "Libya", "soudan du sud": "South Sudan",
  soudan: "Sudan", ethiopie: "Ethiopia", "afrique du sud": "South Africa", "republique democratique du congo": "Democratic Republic of the Congo",
  rdc: "Democratic Republic of the Congo", bielorussie: "Belarus", georgie: "Georgia", armenie: "Armenia",
  azerbaidjan: "Azerbaijan", birmanie: "Myanmar", thailande: "Thailand", indonesie: "Indonesia", australie: "Australia",
  haiti: "Haiti", tchad: "Chad", cameroun: "Cameroon", somalie: "Somalia", ouganda: "Uganda", tanzanie: "Tanzania",
  erythree: "Eritrea", "cote d'ivoire": "Ivory Coast", guinee: "Guinea", "pays-bas": "Netherlands", suisse: "Switzerland",
  suede: "Sweden", norvege: "Norway", danemark: "Denmark", autriche: "Austria", hongrie: "Hungary", roumanie: "Romania",
  serbie: "Serbia", croatie: "Croatia", irlande: "Ireland", groenland: "Greenland", islande: "Iceland", perou: "Peru",
  chili: "Chile", equateur: "Ecuador", bolivie: "Bolivia", cambodge: "Cambodia", malaisie: "Malaysia", singapour: "Singapore",
  ouzbekistan: "Uzbekistan", mongolie: "Mongolia", moscou: "Moscow", pekin: "Beijing", londres: "London",
  bruxelles: "Brussels", geneve: "Geneva", varsovie: "Warsaw", "nouvelle-caledonie": "New Caledonia",
};
/** Gentilés français (masculin singulier, sans accents) ; féminins et pluriels reconnus. */
const FR_DEMONYMS: Record<string, string> = {
  israelien: "Israel", iranien: "Iran", libanais: "Lebanon", syrien: "Syria", saoudien: "Saudi Arabia", irakien: "Iraq",
  palestinien: "Gaza", yemenite: "Yemen", turc: "Turkey", turque: "Turkey", russe: "Russia", ukrainien: "Ukraine",
  americain: "United States", chinois: "China", egyptien: "Egypt", jordanien: "Jordan", afghan: "Afghanistan",
  pakistanais: "Pakistan", indien: "India", japonais: "Japan", allemand: "Germany", britannique: "United Kingdom",
  soudanais: "Sudan", venezuelien: "Venezuela", mexicain: "Mexico", bresilien: "Brazil", algerien: "Algeria",
  marocain: "Morocco", tunisien: "Tunisia", libyen: "Libya", malien: "Mali", emirien: "United Arab Emirates", qatari: "Qatar",
};
/** Recherche dans une table de mots : « constructor » ou « tostring » ne doivent pas renvoyer les fonctions d'Object. */
const lookup = (table: Record<string, string>, w: string): string | undefined =>
  Object.hasOwn(table, w) ? table[w] : undefined;
const frDemonym = (w: string): string | undefined =>
  lookup(FR_DEMONYMS, w) ?? lookup(FR_DEMONYMS, w.replace(/s$/, "")) ?? lookup(FR_DEMONYMS, w.replace(/s?$/, "").replace(/(ne|e)$/, ""));

// « Iran-backed rebels », « Saudi-led coalition », « milices pro-iraniennes » : le pays cité n'est pas le lieu de l'événement.
const NOT_HERE = "(?![-\\s](?:backed|led|linked|allied|aligned|funded|supported|sponsored|based)\\b)";
const placeRe = (name: string): RegExp =>
  new RegExp(`(?<!pro-)\\b${fold(name).replace(/[-\s]+/g, "[-\\s]+").replace(/'/g, "['’ ]")}\\b${NOT_HERE}`);
const PLACE_PATTERNS = [
  ...PLACES.map((p) => ({ name: p, re: placeRe(p) })),
  ...Object.entries(FR_PLACES).map(([fr, name]) => ({ name, re: placeRe(fr) })),
];
/** Noms de pays de la liste (jusqu'à « Zimbabwe ») : géocodés en tant que pays. */
export const COUNTRY_NAMES = new Set(PLACES.slice(0, PLACES.indexOf("Zimbabwe") + 1).map((p) => p.toLowerCase()));
const DEMONYMS: Record<string, string> = {
  ukrainian: "Ukraine", russian: "Russia", israeli: "Israel", palestinian: "Gaza", chinese: "China", iranian: "Iran",
  indian: "India", pakistani: "Pakistan", syrian: "Syria", sudanese: "Sudan", turkish: "Turkey", japanese: "Japan",
  korean: "South Korea", mexican: "Mexico", brazilian: "Brazil", french: "France", german: "Germany", british: "United Kingdom",
  american: "United States", "u.s.": "United States", nigerian: "Nigeria", afghan: "Afghanistan",
  venezuelan: "Venezuela", lebanese: "Lebanon", iraqi: "Iraq", yemeni: "Yemen", egyptian: "Egypt", filipino: "Philippines",
  saudi: "Saudi Arabia", jordanian: "Jordan", emirati: "United Arab Emirates", qatari: "Qatar",
};
// Groupes armés : leur base, en tout dernier recours (un lieu ou une nationalité cités passent avant).
const GROUPS: Record<string, string> = {
  houthi: "Yemen", houthis: "Yemen", hezbollah: "Lebanon", hamas: "Gaza",
  // Dirigeants et institutions : situent un titre qui ne nomme aucun pays (« Netanyahu says… »).
  netanyahu: "Israel", knesset: "Israel", idf: "Israel", tsahal: "Israel", eisenkot: "Israel", mossad: "Israel",
  khamenei: "Iran", irgc: "Iran", pezeshkian: "Iran", araghchi: "Iran",
  erdogan: "Turkey", "al-sharaa": "Syria", sharaa: "Syria", assad: "Syria",
  "bin salman": "Saudi Arabia", mbs: "Saudi Arabia", sisi: "Egypt", "abbas": "West Bank",
};

// « the Saudi capital » → Riyadh, etc.
const CAPITAL_PHRASES = Object.entries({
  saudi: "Riyadh", yemeni: "Sanaa", yemen: "Sanaa", lebanese: "Beirut", syrian: "Damascus", iraqi: "Baghdad",
  iranian: "Tehran", israeli: "Jerusalem", jordanian: "Amman", qatari: "Doha", emirati: "Abu Dhabi", egyptian: "Cairo",
  ukrainian: "Kyiv", russian: "Moscow", sudanese: "Khartoum",
}).map(([adj, name]) => ({ name, re: new RegExp(`\\b${adj}s?\\s+capital\\b`) }));
// « la capitale saoudienne » → Riyad, etc.
const FR_CAPITAL_PHRASES = Object.entries({
  saoudienne: "Riyadh", yemenite: "Sanaa", libanaise: "Beirut", syrienne: "Damascus", irakienne: "Baghdad",
  iranienne: "Tehran", israelienne: "Jerusalem", jordanienne: "Amman", egyptienne: "Cairo", ukrainienne: "Kyiv", russe: "Moscow",
}).map(([adj, name]) => ({ name, re: new RegExp(`\\bcapitale\\s+${adj}\\b`) }));

/** Premier lieu connu cité dans le texte (le plus tôt dans la phrase). */
export function findPlaceInText(text: string): string | null {
  const t = fold(text);
  let best: { name: string; at: number } | null = null;
  for (const p of [...CAPITAL_PHRASES, ...FR_CAPITAL_PHRASES, ...PLACE_PATTERNS]) {
    const m = p.re.exec(t);
    // À position égale, le nom le plus long gagne (« South Sudan » plutôt que « Sudan »).
    if (m && (!best || m.index < best.at || (m.index === best.at && p.name.length > best.name.length))) best = { name: p.name, at: m.index };
  }
  if (best) return best.name;
  // Nationalités, sauf « saudi-led », « iranian-backed »… puis groupes armés.
  const words = t
    .replace(/\b([a-z.]+)[-\s](?:backed|led|linked|allied|aligned|funded|supported|sponsored|based)\b/g, " ")
    .replace(/\bpro-[a-z]+/g, " ")
    .split(/[^a-z.]+/);
  for (const w of words) {
    const d = lookup(DEMONYMS, w);
    if (d) return d;
  }
  for (const w of words) {
    const fr = frDemonym(w);
    if (fr) return fr;
  }
  for (const w of words) {
    const g = lookup(GROUPS, w);
    if (g) return g;
  }
  for (const [k, v] of Object.entries(GROUPS)) if (k.includes(" ") && t.includes(k)) return v;
  return null;
}
