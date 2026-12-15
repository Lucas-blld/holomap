import type { GprCountry, GprData, UcdpData } from "../../../shared/types";
import { $, el } from "../format";
import { lang, locale, tr } from "../i18n";

const SOURCE_URL = "https://www.matteoiacoviello.com/gpr.htm";
const UCDP_URL = "https://ucdp.uu.se/";
const SVG = "http://www.w3.org/2000/svg";
// Formats recréés à chaque changement de langue.
const fmt = { locale: "", num: null as unknown as Intl.NumberFormat, pct: null as unknown as Intl.NumberFormat,
  day: null as unknown as Intl.DateTimeFormat, month: null as unknown as Intl.DateTimeFormat, regions: null as unknown as Intl.DisplayNames };
function formats(): typeof fmt {
  if (fmt.locale !== locale) {
    fmt.locale = locale;
    fmt.num = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    fmt.pct = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    fmt.day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    fmt.month = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
    fmt.regions = new Intl.DisplayNames(lang, { type: "region" });
  }
  return fmt;
}
const num = { format: (v: number): string => formats().num.format(v) };
const pct = { format: (v: number): string => formats().pct.format(v) };
const dayFmt = { format: (d: Date): string => formats().day.format(d) };
const monthFmt = { format: (d: Date): string => formats().month.format(d) };

/** Nom d'un pays (code ISO à 2 lettres) dans la langue choisie. */
export function countryName(code: string): string {
  try {
    return formats().regions.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Niveau de l'indice mondial (moyenne 1985-2019 = 100). */
export function gprLevel(v: number): { label: string; color: string } {
  if (v < 80) return { label: tr("Calme", "Calm"), color: "var(--cyan)" };
  if (v < 120) return { label: tr("Normal", "Normal"), color: "var(--cyan)" };
  if (v < 180) return { label: tr("Élevé", "High"), color: "var(--yellow)" };
  if (v < 300) return { label: tr("Très élevé", "Very high"), color: "var(--orange)" };
  return { label: tr("Extrême", "Extreme"), color: "var(--magenta)" };
}

/** Position d'un pays par rapport à sa propre moyenne. */
export function countryLevel(c: GprCountry): { label: string; color: string; ratio: number } {
  const ratio = c.avg > 0 ? c.share / c.avg : 1;
  if (ratio < 0.8) return { label: tr("sous sa moyenne", "below its average"), color: "var(--cyan)", ratio };
  if (ratio < 1.25) return { label: tr("dans sa moyenne", "around its average"), color: "var(--cyan)", ratio };
  if (ratio < 2) return { label: tr("au-dessus de sa moyenne", "above its average"), color: "var(--yellow)", ratio };
  if (ratio < 4) return { label: tr("très au-dessus de sa moyenne", "well above its average"), color: "var(--orange)", ratio };
  return { label: tr("exceptionnellement haut", "exceptionally high"), color: "var(--magenta)", ratio };
}

/** Courbe SVG simple ; « base » trace une ligne de référence pointillée (la moyenne). */
export function sparkline(values: number[], w: number, h: number, base?: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("spark");
  if (values.length < 2) return svg;
  const max = Math.max(...values, base ?? 0) * 1.05;
  const min = Math.min(0, ...values);
  const x = (i: number): number => (i / (values.length - 1)) * w;
  const y = (v: number): number => h - 1 - ((v - min) / (max - min || 1)) * (h - 2);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = document.createElementNS(SVG, "polygon");
  area.setAttribute("points", `0,${h} ${pts} ${w},${h}`);
  area.classList.add("spark-area");
  const line = document.createElementNS(SVG, "polyline");
  line.setAttribute("points", pts);
  line.classList.add("spark-line");
  svg.append(area, line);
  if (base !== undefined) {
    const b = document.createElementNS(SVG, "line");
    b.setAttribute("x1", "0");
    b.setAttribute("x2", String(w));
    b.setAttribute("y1", y(base).toFixed(1));
    b.setAttribute("y2", y(base).toFixed(1));
    b.classList.add("spark-base");
    svg.append(b);
  }
  return svg;
}

function link(text: string, href: string): HTMLAnchorElement {
  const a = el("a", undefined, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function credit(): HTMLElement {
  const p = el("p", "gpr-credit", tr("Médias : indice GPR de Caldara et Iacoviello (CC BY) · ", "Media: GPR index by Caldara and Iacoviello (CC BY) · "));
  p.append(link("matteoiacoviello.com", SOURCE_URL));
  return p;
}

function ucdpCredit(): HTMLElement {
  const p = el("p", "gpr-credit", tr("Terrain : UCDP Candidate, université d'Uppsala (CC BY) · ", "Ground: UCDP Candidate, Uppsala University (CC BY) · "));
  p.append(link("ucdp.uu.se", UCDP_URL));
  return p;
}

const mean = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length);
const monthLabel = (m: string): string => monthFmt.format(new Date(`${m}-01`));

/** Couleur d'un nombre de morts sur un mois. */
export function deathsColor(d: number): string {
  if (d < 25) return "var(--cyan)";
  if (d < 100) return "var(--yellow)";
  if (d < 1000) return "var(--orange)";
  return "var(--magenta)";
}

/** Tendance du dernier mois par rapport à la moyenne des mois précédents. */
export function trend(series: number[]): string {
  const last = series.at(-1) ?? 0;
  const before = mean(series.slice(0, -1));
  if (before < 1 && last < 1) return tr("aucune violence recensée sur la période", "no violence recorded over the period");
  if (before < 1) return tr("nouveau : rien les mois précédents", "new: nothing in previous months");
  const r = last / before;
  if (r >= 1.5) return tr(`en hausse (×${pct.format(r)} sur la moyenne des mois précédents)`, `rising (×${pct.format(r)} vs. the previous months' average)`);
  if (r <= 0.67) return tr(`en baisse (×${pct.format(r)} sur la moyenne des mois précédents)`, `falling (×${pct.format(r)} vs. the previous months' average)`);
  return tr("stable par rapport aux mois précédents", "stable compared with previous months");
}

/**
 * Jauge de la tension mondiale dans l'en-tête : l'indice médiatique (GPR), et dans le détail,
 * la violence réellement constatée sur le terrain (UCDP).
 */
export class GprGauge {
  private btn = $("gpr-btn") as HTMLButtonElement;
  private pop = $("gpr-pop");
  private data: GprData | null = null;
  private ucdp: UcdpData | null = null;
  /** Clic sur un pays du classement « sur le terrain ». */
  onCountry: (code: string) => void = () => {};

  constructor() {
    this.btn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });
    document.addEventListener("pointerdown", (e) => {
      if (this.isOpen && !this.pop.contains(e.target as Node) && !this.btn.contains(e.target as Node)) this.toggle(false);
    });
  }

  get isOpen(): boolean {
    return !this.pop.hidden;
  }

  toggle(force?: boolean): void {
    const open = force ?? !this.isOpen;
    this.pop.hidden = !open;
    this.btn.setAttribute("aria-expanded", String(open));
    if (open) this.renderPop();
  }

  set(data: GprData | null): void {
    this.data = data;
    const last = data?.daily.at(-1);
    this.btn.hidden = !last;
    if (!data || !last) return;
    const lvl = gprLevel(last.ma7);
    this.btn.style.setProperty("--lvl", lvl.color);
    this.btn.replaceChildren(
      el("span", "gpr-k", tr("RISQUE MONDIAL", "GLOBAL RISK")),
      el("span", "gpr-v", num.format(last.ma7)),
      el("span", "gpr-l", lvl.label),
      sparkline(data.daily.slice(-90).map((d) => d.ma7), 64, 18, 100),
    );
    this.btn.title = tr(
      `Tension géopolitique dans les médias : ${num.format(last.ma7)} en moyenne sur 7 jours (normale = 100) · ${lvl.label}. Cliquez pour la comparer au terrain.`,
      `Geopolitical tension in the media: ${num.format(last.ma7)} on a 7-day average (normal = 100) · ${lvl.label}. Click to compare it with the ground.`,
    );
    if (this.isOpen) this.renderPop();
  }

  setUcdp(data: UcdpData | null): void {
    this.ucdp = data;
    if (this.isOpen) this.renderPop();
  }

  private renderPop(): void {
    const parts: HTMLElement[] = [el("h2", undefined, tr("Tension géopolitique mondiale", "Global geopolitical tension"))];
    const d = this.data;
    const last = d?.daily.at(-1);
    if (d && last) {
      const lvl = gprLevel(last.ma7);
      this.pop.style.setProperty("--lvl", lvl.color);
      const week = d.daily.slice(-7);
      const peak = d.daily.reduce((a, b) => (b.ma7 > a.ma7 ? b : a));
      const head = el("div", "gpr-head");
      const big = el("span", "gpr-big", num.format(last.ma7));
      big.style.color = lvl.color;
      head.append(big, el("span", "gpr-big-l", tr(`${lvl.label} · moyenne sur 7 jours, normale = 100`, `${lvl.label} · 7-day average, normal = 100`)));
      const chart = el("div", "gpr-chart");
      chart.append(
        sparkline(d.daily.map((x) => x.ma7), 300, 60, 100),
        el("div", "gpr-axis", `${dayFmt.format(new Date(d.daily[0]!.date))} → ${dayFmt.format(new Date(last.date))}`),
      );
      const split = el("dl", "gpr-split");
      for (const [k, v, hint] of [
        [tr("Menaces", "Threats"), mean(week.map((x) => x.threat)), tr("menaces de guerre, renforcements militaires, menaces nucléaires et terroristes", "war threats, military build-ups, nuclear and terrorist threats")],
        [tr("Actes", "Acts"), mean(week.map((x) => x.act)), tr("guerres déclenchées, escalades, attentats", "wars started, escalations, terrorist attacks")],
        [tr("Pic sur un an", "1-year peak"), peak.ma7, tr(`le ${dayFmt.format(new Date(peak.date))}`, `on ${dayFmt.format(new Date(peak.date))}`)],
      ] as const) {
        const div = el("div");
        div.title = hint;
        div.append(el("dt", undefined, k), el("dd", undefined, num.format(v)));
        split.append(div);
      }
      parts.push(
        el("h3", "gpr-sub", tr("Dans les médias · cette semaine", "In the media · this week")),
        head,
        chart,
        split,
        el("p", "gpr-text", tr("Part des articles de 10 grands journaux anglophones consacrés aux tensions géopolitiques. Mesure l'inquiétude, pas les faits. Mise à jour chaque lundi.", "Share of articles in 10 major English-language newspapers about geopolitical tensions. Measures concern, not facts. Updated every Monday.")),
      );
    }
    const u = this.ucdp;
    if (u && u.months.length) {
      const i = u.months.length - 1;
      const deaths = u.world.deaths[i] ?? 0;
      const head = el("div", "gpr-head");
      const big = el("span", "gpr-big", num.format(deaths));
      big.style.color = deathsColor(deaths);
      head.append(big, el("span", "gpr-big-l", tr(
        `morts dans ${num.format(u.world.events[i] ?? 0)} affrontements · dont ${num.format(u.world.civilians[i] ?? 0)} civils · ${trend(u.world.deaths)}`,
        `deaths in ${num.format(u.world.events[i] ?? 0)} clashes · including ${num.format(u.world.civilians[i] ?? 0)} civilians · ${trend(u.world.deaths)}`,
      )));
      const top = Object.entries(u.countries)
        .map(([code, c]) => ({ code, d: c.deaths[i] ?? 0 }))
        .filter((x) => x.d > 0)
        .sort((a, b) => b.d - a.d)
        .slice(0, 6);
      const ol = el("ol", "gpr-top");
      for (const t of top) {
        const b = el("button");
        b.append(el("span", undefined, countryName(t.code)), el("span", "n", num.format(t.d)));
        b.style.setProperty("--c", deathsColor(t.d));
        b.title = tr(`Voir ${countryName(t.code)} dans la liste`, `Show ${countryName(t.code)} in the list`);
        b.addEventListener("click", () => {
          this.toggle(false);
          this.onCountry(t.code);
        });
        const li = el("li");
        li.append(b);
        ol.append(li);
      }
      parts.push(
        el("h3", "gpr-sub", tr(`Sur le terrain · ${monthLabel(u.months[i]!)}`, `On the ground · ${monthLabel(u.months[i]!)}`)),
        head,
        ol,
        el("p", "gpr-text", tr("Affrontements, frappes et violences contre des civils vérifiés par l'université d'Uppsala. Ce sont des faits, mais publiés avec environ 6 semaines de retard ; les tensions sans violence (troupes massées, menaces) n'y figurent pas.", "Clashes, strikes and violence against civilians verified by Uppsala University. These are facts, but published about 6 weeks late; non-violent tensions (troop build-ups, threats) are not included.")),
      );
    }
    if (d) parts.push(credit());
    if (u) parts.push(ucdpCredit());
    this.pop.replaceChildren(...parts);
  }
}

/** Encadré affiché dans la liste quand un pays est choisi : tension dans les médias et sur le terrain. */
export function gprCountryCard(code: string, data: GprData | null, ucdp: UcdpData | null): HTMLElement {
  const box = el("div", "gpr-country");
  const c = data?.countries[code];
  if (c) {
    const lvl = countryLevel(c);
    const top = el("div", "gpr-country-top");
    const v = el("span", "gpr-country-v", `${pct.format(c.share)} %`);
    v.style.color = lvl.color;
    const txt = el("span", "gpr-country-t");
    txt.append(
      el("strong", undefined, tr(`Médias · ${monthLabel(c.month)}`, `Media · ${monthLabel(c.month)}`)),
      el("span", undefined, tr(`des articles · ${lvl.label} (${pct.format(c.avg)} %, ×${pct.format(lvl.ratio)})`, `of articles · ${lvl.label} (${pct.format(c.avg)} %, ×${pct.format(lvl.ratio)})`)),
    );
    const line = sparkline(c.recent, 90, 26, c.avg);
    line.style.setProperty("--lvl", lvl.color);
    top.append(v, txt, line);
    top.title = tr(
      "Part des articles des 10 journaux qui traitent d'un risque géopolitique et citent ce pays, sur le dernier mois publié. Courbe : 24 derniers mois ; pointillés : moyenne 1985-2019.",
      "Share of articles in the 10 newspapers about a geopolitical risk that mention this country, over the latest published month. Curve: last 24 months; dotted line: 1985-2019 average.",
    );
    box.append(top);
  } else if (data) {
    box.append(el("p", "gpr-none", tr(`Médias : pas d'indice publié pour ce pays (44 pays couverts, ni l'Iran ni l'Irak).`, "Media: no index published for this country (44 countries covered, neither Iran nor Iraq).")));
  }
  if (ucdp && ucdp.months.length) {
    const i = ucdp.months.length - 1;
    const u = ucdp.countries[code];
    const deaths = u?.deaths[i] ?? 0;
    const top = el("div", "gpr-country-top");
    const v = el("span", "gpr-country-v", num.format(deaths));
    v.style.color = deathsColor(deaths);
    const txt = el("span", "gpr-country-t");
    const detail = u
      ? tr(
          `mort(s) · ${num.format(u.events[i] ?? 0)} affrontement(s), dont ${num.format(u.civilians[i] ?? 0)} civil(s) tué(s) · ${trend(u.deaths)}`,
          `death(s) · ${num.format(u.events[i] ?? 0)} clash(es), ${num.format(u.civilians[i] ?? 0)} civilian(s) killed · ${trend(u.deaths)}`,
        )
      : tr(
          `aucune violence armée recensée de ${monthLabel(ucdp.months[0]!)} à ${monthLabel(ucdp.months[i]!)}`,
          `no armed violence recorded from ${monthLabel(ucdp.months[0]!)} to ${monthLabel(ucdp.months[i]!)}`,
        );
    txt.append(el("strong", undefined, tr(`Terrain · ${monthLabel(ucdp.months[i]!)}`, `Ground · ${monthLabel(ucdp.months[i]!)}`)), el("span", undefined, detail));
    top.append(v, txt);
    if (u) {
      const line = sparkline(u.deaths, 90, 26);
      line.style.setProperty("--lvl", deathsColor(deaths));
      top.append(line);
    }
    top.title = tr(
      `Violence armée vérifiée par l'université d'Uppsala (UCDP) pour ce pays. Courbe : morts par mois, de ${monthLabel(ucdp.months[0]!)} à ${monthLabel(ucdp.months[i]!)}.`,
      `Armed violence verified by Uppsala University (UCDP) for this country. Curve: deaths per month, from ${monthLabel(ucdp.months[0]!)} to ${monthLabel(ucdp.months[i]!)}.`,
    );
    box.append(top);
  }
  if (c) box.append(credit());
  if (ucdp) box.append(ucdpCredit());
  return box.childElementCount ? box : el("div");
}
