import type { NewsEvent } from "../../../shared/types";
import { $, clock, el, placeLabel, relative, sevColor } from "../format";
import { evTitle } from "../i18n";

const MAX = 50;

/** Journal des 50 dernières alertes (icône cloche). */
export class AlertLog {
  private items: NewsEvent[] = [];
  private unread = 0;
  private panel = $("log");
  private btn = $("btn-log");
  onPick: (ev: NewsEvent) => void = () => {};

  constructor() {
    this.btn.addEventListener("click", () => this.toggle());
    $("log-close").addEventListener("click", () => this.toggle(false));
  }

  setAll(list: NewsEvent[]): void {
    this.items = list.slice(0, MAX);
    this.render();
  }

  add(ev: NewsEvent, countUnread = true): void {
    this.items = [ev, ...this.items.filter((e) => e.id !== ev.id)].slice(0, MAX);
    if (countUnread && this.panel.hidden) this.unread++;
    this.render();
  }

  toggle(force?: boolean): void {
    const open = force ?? this.panel.hidden;
    this.panel.hidden = !open;
    this.btn.setAttribute("aria-expanded", String(open));
    if (open) {
      this.unread = 0;
      this.render();
    }
  }

  /** Redessine (changement de langue). */
  render(): void {
    const badge = $("log-badge");
    badge.hidden = this.unread === 0;
    badge.textContent = String(this.unread);
    $("log-empty").hidden = this.items.length > 0;
    $("log-list").replaceChildren(
      ...this.items.map((ev) => {
        const li = el("li");
        const b = el("button");
        b.style.setProperty("--sev", sevColor(ev));
        b.append(el("span", "t", evTitle(ev)), el("span", "m", `${placeLabel(ev)} · ${clock(ev.occurredAt)} · ${relative(ev.occurredAt)}`));
        b.addEventListener("click", () => this.onPick(ev));
        li.append(b);
        return li;
      }),
    );
  }
}
