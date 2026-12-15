import type { NewsEvent } from "../../../shared/types";
import { $, clock, el, placeLabel, sevColor, sevLabel } from "../format";
import { evTitle, tr } from "../i18n";

const MAX_VISIBLE = 3;
const LIFE_MS = 8000;

/** Bandeaux holographiques empilés : 3 au maximum, les autres vont seulement dans le journal. */
export class Toasts {
  private box = $("toasts");
  onZoom: (ev: NewsEvent) => void = () => {};

  /** Renvoie false si l'alerte n'a pas pu être affichée (pile pleine). */
  show(ev: NewsEvent, zoomed: boolean): boolean {
    const visible = this.box.querySelectorAll(".toast:not(.leaving)").length;
    if (visible >= MAX_VISIBLE) return false;
    this.render(ev, zoomed);
    return true;
  }

  private render(ev: NewsEvent, zoomed: boolean): void {
    const t = el("div", "toast");
    t.setAttribute("role", "alert");
    t.style.setProperty("--sev", sevColor(ev));
    t.style.setProperty("--life", `${LIFE_MS}ms`);
    const head = el("div", "toast-head");
    head.append(el("span", undefined, tr("▲ ALERTE", "▲ ALERT")), el("span", undefined, sevLabel(ev).toUpperCase()));
    const actions = el("div", "toast-actions");
    if (!zoomed) {
      const z = el("button", undefined, tr("Zoomer", "Zoom in"));
      z.addEventListener("click", () => {
        this.onZoom(ev);
        dismiss();
      });
      actions.append(z);
    } else {
      const o = el("button", undefined, tr("Fiche", "Details"));
      o.addEventListener("click", () => {
        this.onZoom(ev);
        dismiss();
      });
      actions.append(o);
    }
    const close = el("button", "toast-close", "✕");
    close.setAttribute("aria-label", tr("Fermer l'alerte", "Close alert"));
    close.addEventListener("click", () => dismiss());
    actions.append(close);
    t.append(head, el("div", "toast-title", evTitle(ev)), el("div", "toast-meta", `${placeLabel(ev)} · ${clock(ev.occurredAt)}`), actions);
    this.box.prepend(t);

    let timer = window.setTimeout(() => dismiss(), LIFE_MS);
    t.addEventListener("mouseenter", () => window.clearTimeout(timer));
    t.addEventListener("mouseleave", () => (timer = window.setTimeout(() => dismiss(), 2500)));

    let gone = false;
    const dismiss = (): void => {
      if (gone) return;
      gone = true;
      window.clearTimeout(timer);
      t.classList.add("leaving");
      window.setTimeout(() => t.remove(), 350);
    };
  }
}
