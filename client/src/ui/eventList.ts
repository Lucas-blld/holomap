import type { NewsEvent } from "../../../shared/types";
import { $, catLabel, clock, el, placeLabel, relative, sevColor } from "../format";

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

  constructor() {
    this.btn.addEventListener("click", () => this.toggle());
    $("list-close").addEventListener("click", () => this.toggle(false));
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

  private render(): void {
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
      b.append(el("span", "t", ev.title), el("span", "m", meta));
      if (ev.video) b.append(el("span", "v", "▶ vidéo"));
      b.addEventListener("click", () => this.onPick(ev));
      li.append(b);
      return li;
    });
    if (sorted.length > MAX_ROWS) {
      rows.push(el("li", "list-more", `… et ${sorted.length - MAX_ROWS} autres : affinez avec les filtres.`));
    }
    $("list-items").replaceChildren(...rows);
  }
}
