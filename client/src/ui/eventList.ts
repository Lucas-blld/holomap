import type { NewsEvent } from "../../../shared/types";
import { $, catLabel, clock, el, placeLabel, relative, sevColor } from "../format";
import { countryName } from "./gpr";
import { evTitle, lang, tr } from "../i18n";

type Sort = "time" | "severity";
const MAX_ROWS = 300; // au-delà, la liste devient illisible et lente : on invite à filtrer

/** Liste des événements affichés sur le globe (mêmes filtres), triée par heure ou par gravité. */
export class EventList {
  private panel = $("events-list");
  private btn = $("btn-list");
  private sort: Sort = "time";
  private items: NewsEvent[] = [];
  private selectedId: string | null = null;
  onPick: (ev: NewsEvent) => void = () => {};
  onToggle: (open: boolean) => void = () => {};
  /** Pays choisi dans la liste (code ISO à 2 lettres), ou null pour tous. */
  onCountry: (code: string | null) => void = () => {};
  private countrySel = $("list-country") as HTMLSelectElement;
  private countryClear = $("list-country-clear") as HTMLButtonElement;
  private countrySig = "";

  constructor() {
    this.btn.addEventListener("click", () => this.toggle());
    $("list-close").addEventListener("click", () => this.toggle(false));
    this.countrySel.addEventListener("change", () => this.onCountry(this.countrySel.value || null));
    this.countryClear.addEventListener("click", () => this.onCountry(null));
    for (const b of this.panel.querySelectorAll<HTMLButtonElement>("[data-sort]")) {
      b.addEventListener("click", () => {
        this.sort = b.dataset.sort as Sort;
        this.panel.querySelectorAll("[data-sort]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
        this.render();
      });
    }
  }

  get isOpen(): boolean {
    return !this.panel.hidden;
  }

  toggle(force?: boolean): void {
    const open = force ?? !this.isOpen;
    if (open === this.isOpen) return;
    this.panel.hidden = !open;
    this.btn.setAttribute("aria-pressed", String(open));
    this.btn.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("list-open", open);
    if (open) this.render();
    this.onToggle(open);
  }

  /** Événements visibles et description des filtres (« Moyen-Orient · 24 h »). */
  update(items: NewsEvent[], scope: string, selectedId: string | null): void {
    this.items = items;
    this.selectedId = selectedId;
    $("list-scope").textContent = scope;
    if (this.isOpen) this.render();
  }

  /**
   * Menu des pays : ceux qui ont des événements avec les filtres actuels, par ordre alphabétique
   * (noms dans la langue choisie, accents ignorés : « Égypte » avec les E). Le pays choisi reste dans le menu même sans événement.
   */
  setCountries(counts: Map<string, number>, selected: string | null): void {
    const entries = [...counts.entries()];
    if (selected && !counts.has(selected)) entries.push([selected, 0]);
    const list = entries
      .map(([c, n]) => [c, n, countryName(c)] as const)
      .sort((a, b) => a[2].localeCompare(b[2], lang, { sensitivity: "base" }))
      .map(([c, n]) => [c, n] as const);
    const total = [...counts.values()].reduce((s, n) => s + n, 0);
    const sig = `${lang}|${selected}|${list.map(([c, n]) => c + n).join(",")}`;
    this.countryClear.hidden = !selected;
    // Pas de reconstruction pendant que le menu est ouvert (il se refermerait sous le doigt).
    if (sig === this.countrySig || document.activeElement === this.countrySel) return;
    this.countrySig = sig;
    const all = el("option", undefined, tr(`Tous les pays (${total})`, `All countries (${total})`));
    all.value = "";
    const opts = list.map(([c, n]) => {
      const o = el("option", undefined, `${countryName(c)} (${n})`);
      o.value = c;
      return o;
    });
    this.countrySel.replaceChildren(all, ...opts);
    this.countrySel.value = selected ?? "";
  }

  /** Encadré sous le menu des pays (indice de risque du pays choisi). */
  setCountryInfo(node: HTMLElement | null): void {
    $("list-gpr").replaceChildren(...(node ? [node] : []));
  }

  /** Redessine (changement de langue). */
  render(): void {
    const sorted = [...this.items].sort((a, b) =>
      this.sort === "severity"
        ? b.severity - a.severity || b.occurredAt.localeCompare(a.occurredAt)
        : b.occurredAt.localeCompare(a.occurredAt),
    );
    $("list-count").textContent = `· ${sorted.length}`;
    $("list-empty").hidden = sorted.length > 0;
    const rows = sorted.slice(0, MAX_ROWS).map((ev) => {
      const li = el("li");
      const b = el("button");
      b.style.setProperty("--sev", sevColor(ev));
      if (ev.id === this.selectedId) b.classList.add("current");
      const meta = `${ev.severity}/5 · ${catLabel(ev)} · ${placeLabel(ev)} · ${clock(ev.occurredAt)} (${relative(ev.occurredAt)})`;
      b.append(el("span", "t", evTitle(ev)), el("span", "m", meta));
      if (ev.video) b.append(el("span", "v", tr("▶ vidéo", "▶ video")));
      b.addEventListener("click", () => this.onPick(ev));
      li.append(b);
      return li;
    });
    if (sorted.length > MAX_ROWS) {
      rows.push(el("li", "list-more", tr(`… et ${sorted.length - MAX_ROWS} autres : affinez avec les filtres.`, `… and ${sorted.length - MAX_ROWS} more: narrow down with the filters.`)));
    }
    $("list-items").replaceChildren(...rows);
  }
}
