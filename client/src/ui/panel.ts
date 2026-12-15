import type { NewsEvent } from "../../../shared/types";
import { $, catLabel, clock, el, placeLabel, relative, sevColor, sevLabel } from "../format";
import { evSummary, evTitle, tr } from "../i18n";

/** Fiche détaillée (panneau latéral, feuille du bas sur mobile). */
export class EventPanel {
  private root = $("panel");
  private current: NewsEvent | null = null;
  onClose: () => void = () => {};

  constructor() {
    $("panel-close").addEventListener("click", () => this.onClose());
  }

  get openId(): string | null {
    return this.current?.id ?? null;
  }

  /** Redessine la fiche ouverte (changement de langue). */
  refresh(): void {
    if (this.current && !this.root.hidden) {
      const ev = this.current;
      this.current = null; // force le rendu du lien vidéo dans la nouvelle langue
      this.show(ev);
    }
  }

  show(ev: NewsEvent): void {
    const sameVideo = this.current?.id === ev.id && JSON.stringify(this.current.video) === JSON.stringify(ev.video);
    this.current = ev;
    this.root.style.setProperty("--sev", sevColor(ev));
    $("panel-category").textContent = catLabel(ev);
    $("panel-severity").textContent = sevLabel(ev);
    $("panel-title").textContent = evTitle(ev);
    $("panel-place").textContent = placeLabel(ev);
    $("panel-time").textContent = `${clock(ev.occurredAt)} (${relative(ev.occurredAt)})`;
    $("panel-coords").textContent = `${ev.lat.toFixed(2)}°, ${ev.lon.toFixed(2)}°`;
    $("panel-summary").textContent = evSummary(ev);

    if (!sameVideo) this.renderVideo(ev);

    const list = $("panel-sources");
    list.replaceChildren(
      ...ev.sources.map((s) => {
        const li = el("li");
        li.append(el("span", "src-name", s.name));
        const a = el("a", undefined, s.title || s.url);
        a.href = s.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        li.append(a);
        return li;
      }),
    );
    const read = $("panel-read") as HTMLAnchorElement;
    const first = ev.sources[0];
    read.hidden = !first;
    if (first) read.href = first.url;

    const wasHidden = this.root.hidden;
    this.root.hidden = false;
    if (wasHidden) (this.root.querySelector(".panel-frame") as HTMLElement).scrollTop = 0;
  }

  private renderVideo(ev: NewsEvent): void {
    const box = $("panel-video");
    box.replaceChildren();
    box.classList.remove("external");
    const v = ev.video;
    if (!v) {
      box.hidden = true;
      return;
    }
    if (v.youtubeId) {
      // Lecteur officiel, domaine sans cookie. Aucune vidéo n'est copiée ni téléchargée.
      const f = el("iframe");
      f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtubeId)}?rel=0&modestbranding=1`;
      f.title = v.title;
      f.allow = "accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen";
      f.referrerPolicy = "strict-origin-when-cross-origin";
      f.loading = "lazy";
      box.append(f, el("span", "video-credit", tr(`Vidéo : ${v.channel}`, `Video: ${v.channel}`)));
    } else if (v.externalUrl) {
      box.classList.add("external");
      const a = el("a", "read-link", tr(`▶ Voir la vidéo sur ${v.channel} ↗`, `▶ Watch the video on ${v.channel} ↗`));
      a.href = v.externalUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      box.append(a);
    }
    box.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
    $("panel-video").replaceChildren(); // coupe la lecture
    this.current = null;
  }
}
