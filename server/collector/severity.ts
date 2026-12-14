import type { Category, Severity } from "../../shared/types";

/** Retire les accents et met en minuscules. */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// Racines de mots : reconnues en début de mot (« evacuat » trouve « evacuation »), jamais au milieu.
const CRITICAL = [
  "earthquake", "tsunami", "massacre", "genocide", "nuclear attack", "nuclear strike", "nuclear test", "coup attempt",
  "military coup", "invasion", "invades", "declares war", "mass casualt", "seisme", "tremblement de terre", "coup d'etat",
  "frappe nucleaire",
];
const HIGH = [
  "killed", "dead", "deaths", "death toll", "attack", "explosion", "blast", "bomb", "missile", "airstrike", "air strike",
  "hurricane", "typhoon", "cyclone", "flood", "wildfire", "outbreak", "epidemic", "pandemic", "shooting", "hostage",
  "eruption", "landslide", "famine", "tues", "morts", "attentat", "ouragan", "inondation", "incendie", "epidemie", "fusillade", "otage",
  "kills", "killing", "projectile", "drone attack", "drone strike", "rocket attack", "shelling", "bombard", "injur", "wounded",
  "frappe", "bombardement", "roquette", "blesses",
];
const MEDIUM = [
  "protest", "clashes", "sanction", "crisis", "evacuat", "emergency", "strike", "crash", "resign", "arrest",
  "storm", "drought", "manifestation", "crise", "greve", "demission", "tempete", "secheresse",
];

// Acteurs armés : rendent « strike » militaire.
const ARMED = [
  "israel", "idf", "houthi", "hezbollah", "hamas", "rebel", "militant", "military", "army", "troops", "coalition", "russia",
  "ukrain", "iran", "missile", "drone", "air strike", "airstrike", "air raid", "naval", "jihad", "insurgent",
];

// Propos lourds de conséquences : menaces, ultimatums, escalade, nucléaire.
const RHETORIC = [
  "threat", "warn", "vow", "ultimatum", "retaliat", "escalat", "nuclear", "uranium", "enrichment", "blockade", "mobiliz",
  "mobilis", "ceasefire", "truce", "sanction", "red line", "declares", "menace", "avertit", "met en garde", "riposte",
  "represaille", "escalade", "nucleaire", "blocus", "cessez-le-feu", "treve", "ligne rouge", "promet de",
];
// Acteurs dont les actes et les propos pèsent au-delà de leurs frontières.
const POWERS = [
  "united states", "u.s.", "us ", "america", "washington", "pentagon", "white house", "trump", "china", "beijing", "xi ",
  "russia", "putin", "kremlin", "moscow", "iran", "tehran", "khamenei", "irgc", "israel", "netanyahu", "nato", "european union",
  "saudi", "turkey", "erdogan", "north korea", "pyongyang", "india", "pakistan", "un security council", "security council",
  "etats-unis", "maison blanche", "chine", "pekin", "russie", "moscou", "teheran", "otan", "union europeenne", "arabie saoudite",
  "turquie", "coree du nord", "conseil de securite",
];
// Lieux et infrastructures stratégiques pour le monde entier.
const STRATEGIC = [
  "hormuz", "red sea", "bab el-mandeb", "suez", "taiwan strait", "oil field", "refinery", "pipeline", "gas field", "tanker",
  "nuclear site", "nuclear plant", "natanz", "fordow", "zaporizhzhia", "ormuz", "mer rouge", "raffinerie", "oleoduc", "gazoduc",
  "petrolier", "centrale nucleaire",
];

const escape =(s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Expression qui reconnaît une racine de mot en début de mot. */
const stem = (w: string): RegExp => new RegExp(`(?:^|[^a-z0-9])${escape(w.trim())}`);
const compiled = new Map<string, RegExp>();
const matches = (text: string, w: string): boolean => {
  let re = compiled.get(w);
  if (!re) compiled.set(w, (re = stem(w)));
  return re.test(text);
};
const has = (text: string, words: string[]): boolean => words.some((w) => matches(text, w));

export interface SeverityInput {
  title: string;
  description?: string;
  mentions?: number;
  goldstein?: number;
}

/**
 * Gravité par défaut (1 à 5), utilisée quand l'IA n'est pas disponible ou échoue.
 * Elle estime les répercussions possibles sur le monde : mots-clés de violence, bilan humain,
 * acteurs et lieux stratégiques, propos (menaces, escalade), importance GDELT.
 */
export function defaultSeverity(a: SeverityInput): Severity {
  const text = ` ${fold(`${a.title} ${a.description ?? ""}`)} `;
  const critical = has(text, CRITICAL);
  // « strike » seul peut être une grève ; avec un acteur armé, c'est une frappe.
  const armed = has(text, ARMED);
  const militaryStrike = has(text, ["strike", "strikes"]) && armed;
  const violence = militaryStrike || has(text, HIGH);
  const geopolitical = armed || has(text, POWERS);
  let score = 1;
  if (critical) score += 2;
  else if (violence) score += 1;
  else if (has(text, MEDIUM)) score += 0.5;
  // Violence entre acteurs armés ou puissances : dépasse le cadre local.
  if (!critical && violence && geopolitical) score += 1;
  // Propos d'une puissance ou d'un acteur armé : menace, ultimatum, escalade → au moins « important » (3),
  // et un cran de plus quand le nucléaire est en jeu.
  if (geopolitical && has(text, RHETORIC)) {
    score = Math.max(score + 1, 3);
    if (has(text, ["nuclear", "nucleaire", "atomic", "atomique"])) score += 1;
  }
  // Simple déclaration d'une puissance : au moins « notable ».
  else if (geopolitical && score < 2) score = 2;
  // Infrastructure ou passage stratégique pour le monde entier.
  if (has(text, STRATEGIC) && (violence || has(text, RHETORIC))) score += 1;

  // Bilan humain cité dans le titre.
  const toll = /(\d[\d,. ]*)\s+(?:people\s+|personnes\s+)?(?:killed|dead|deaths|morts|tues|victimes)/.exec(text);
  if (toll?.[1]) {
    const n = Number(toll[1].replace(/[^\d]/g, ""));
    if (n >= 100) score += 2;
    else if (n >= 10) score += 1;
  }
  // Large reprise médiatique (GDELT) : un indice, pas une preuve.
  if ((a.mentions ?? 0) >= 150) score += 1;
  if ((a.goldstein ?? 0) <= -9 && score >= 2) score += 0.5;

  // Sans analyse fine, on ne monte à 5 (critique) que sur un mot-clé critique.
  const max = critical ? 5 : 4;
  return Math.min(max, Math.max(1, Math.floor(score))) as Severity;
}

const CATEGORY_WORDS: [Category, string[]][] = [
  ["catastrophe", ["earthquake", "tsunami", "hurricane", "typhoon", "cyclone", "flood", "wildfire", "volcano", "eruption", "landslide", "drought", "heatwave", "storm", "seisme", "inondation", "ouragan", "incendie de foret", "volcan", "secheresse", "canicule", "tempete"]],
  ["conflit", ["war", "attack", "military", "missile", "airstrike", "air strike", "troops", "militant", "bomb", "ceasefire", "rebel", "shelling", "terror", "army", "drone", "hostage", "projectile", "rocket attack", "intercept", "houthi", "hezbollah", "hamas", "idf", "guerre", "attentat", "armee", "frappe", "bombardement", "roquette", "cessez-le-feu", "otage"]],
  ["sante", ["outbreak", "virus", "epidemic", "pandemic", "vaccine", "cholera", "ebola", "measles", "health", "hospital", "disease", "world health", "mpox", "sante", "epidemie", "maladie", "hopital"]],
  ["technologie", ["ai ", "artificial intelligence", "tech", "cyber", "hack", "software", "chip", "semiconductor", "satellite", "rocket", "spacex", "nasa", "startup", "data breach", "intelligence artificielle", "numerique", "fusee"]],
  ["economie", ["market", "stocks", "economy", "economic", "inflation", "bank", "trade", "tariff", "gdp", "oil price", "currency", "recession", "jobs", "unemployment", "bourse", "economie", "chomage", "croissance", "petrole"]],
  ["politique", ["election", "president", "parliament", "minister", "government", "vote", "senate", "congress", "summit", "diplomat", "election", "gouvernement", "ministre", "parlement", "sommet"]],
];

/** Catégorie par défaut selon les mots-clés ; « politique » si rien ne correspond. */
export function defaultCategory(title: string, description = ""): Category {
  const text = ` ${fold(`${title} ${description}`)} `;
  if (has(text, ["strike", "strikes"]) && has(text, ARMED)) return "conflit";
  let best: Category = "politique";
  let bestScore = 0;
  for (const [cat, words] of CATEGORY_WORDS) {
    const score = words.reduce((n, w) => n + (matches(text, w) ? 1 : 0), 0);
    if (score > bestScore) {
      best = cat;
      bestScore = score;
    }
  }
  return best;
}
