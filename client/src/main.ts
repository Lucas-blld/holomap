import "@fontsource/rajdhani/400.css";
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "@fontsource/orbitron/500.css";
import "@fontsource/orbitron/700.css";
import "./style.css";

import { CATEGORIES, NOTIFY_THRESHOLD, type FocusRegion, type GprData, type HealthInfo, type NewsEvent, type UcdpData } from "../../shared/types";
import { HoloGlobe, type SavedView } from "./globe/HoloGlobe";
import { R } from "./globe/geo";
import { EventStore, type Period } from "./store";
import { STATIC_SITE, api, connectStream } from "./api";
import { $, clock, el, placeLabel, relative, sevColor } from "./format";
import { EventPanel } from "./ui/panel";
import { Toasts } from "./ui/toasts";
import { AlertLog } from "./ui/alertLog";
import { EventList } from "./ui/eventList";
import { GprGauge, countryName, gprCountryCard } from "./ui/gpr";
import { playAlertSound, saveSettings, settings, unlockAudio } from "./settings";
import { applyStatic, categoryLabel, evTitle, lang, locale, onLangChange, setLang, tr } from "./i18n";

// Textes fixes de la page dans la langue choisie (français par défaut).
applyStatic();

const globe = new HoloGlobe($("globe"));
const store = new EventStore();
const panel = new EventPanel();
const toasts = new Toasts();
const log = new AlertLog();
const gauge = new GprGauge();
/** Indice de risque géopolitique (Caldara et Iacoviello), null tant qu'il n'est pas chargé. */
let gpr: GprData | null = null;
/** Violence armée réelle (UCDP), null tant qu'elle n'est pas chargée. */
let ucdp: UcdpData | null = null;
// Pays d'un événement : celui que le globe allume sous son point ; en mer, le code donné par la collecte.
store.countryOf = (ev) => globe.markers.countries.codeAt(ev.lat, ev.lon) || ev.country;
// En développement : accès au globe depuis la console pour le débogage.
if (import.meta.env.DEV) Object.assign(window, { __holo: globe, __store: store });

/** Vue mémorisée avant un zoom automatique, pour « Retour vue d'ensemble ». */
let overview: SavedView | null = null;

// ------------------------------------------------------------------ marqueurs
store.subscribe(() => globe.markers.setItems(store.visible()));
// L'âge des événements évolue : rafraîchit l'estompage chaque minute.
window.setInterval(() => globe.markers.setItems(store.visible()), 60000);

// ------------------------------------------------------------------ fiche
async function openEvent(ev: NewsEvent, fly: boolean): Promise<void> {
  store.setPinned(ev.id);
  globe.markers.setSelected(ev.id);
  globe.setPanelOpen(true);
  document.body.classList.add("panel-open");
  panel.show(ev);
  if (fly) {
    if (!overview) overview = globe.saveView();
    $("btn-overview").hidden = false;
    await globe.flyTo(ev.lat, ev.lon, 200);
  }
}

function closePanel(): void {
  panel.hide();
  globe.markers.setSelected(null);
  globe.setPanelOpen(false);
  document.body.classList.remove("panel-open");
  store.setPinned(null);
}

panel.onClose = closePanel;
globe.onSelect = (ev) => void openEvent(ev, false);
toasts.onZoom = (ev) => void openEvent(store.get(ev.id) ?? ev, true);
log.onPick = (ev) => {
  log.toggle(false);
  void openEvent(store.get(ev.id) ?? ev, true);
};

$("btn-overview").addEventListener("click", () => void backToOverview());
async function backToOverview(): Promise<void> {
  closePanel();
  $("btn-overview").hidden = true;
  const v = overview;
  overview = null;
  if (v) await globe.restoreView(v);
}

// ------------------------------------------------------------------ infobulle
const tip = $("tooltip");
globe.onHover = (ev, x, y) => {
  if (!ev) {
    tip.hidden = true;
    return;
  }
  tip.style.setProperty("--sev", sevColor(ev));
  tip.replaceChildren(el("div", "t", evTitle(ev)), el("div", "m", `${placeLabel(ev)} · ${clock(ev.occurredAt)} · ${relative(ev.occurredAt)}`));
  tip.style.left = `${Math.min(x, window.innerWidth - 300)}px`;
  tip.style.top = `${Math.min(y, window.innerHeight - 90)}px`;
  tip.hidden = false;
};

// ------------------------------------------------------------------ alertes
function handleAlert(ev: NewsEvent): void {
  store.upsert(ev);
  log.add(ev);
  playAlertSound(ev.severity);
  browserNotify(ev);
  // Zoom automatique seulement si l'utilisateur ne manipule pas le globe,
  // et pas plus d'un toutes les 10 s (sinon le bandeau propose « Zoomer »).
  const shown = toasts.show(ev, !globe.isUserInteracting() && Date.now() - lastAutoZoom > 10000);
  const auto = shown && !globe.isUserInteracting() && Date.now() - lastAutoZoom > 10000;
  if (auto) {
    lastAutoZoom = Date.now();
    void openEvent(ev, true);
  }
}
let lastAutoZoom = 0;

function browserNotify(ev: NewsEvent): void {
  if (!("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  const n = new Notification(`HOLOMAP · ${evTitle(ev)}`, {
    body: `${placeLabel(ev)} · ${tr("gravité", "severity")} ${ev.severity}/5`,
    tag: ev.id,
    icon: "/favicon.svg",
  });
  n.onclick = () => {
    window.focus();
    void openEvent(store.get(ev.id) ?? ev, true);
    n.close();
  };
}

// ------------------------------------------------------------------ en-tête
function tickClocks(): void {
  const now = new Date();
  $("clock-utc").textContent = now.toISOString().slice(11, 19);
  $("clock-local").textContent = now.toLocaleTimeString(locale);
}
tickClocks();
window.setInterval(tickClocks, 1000);

let health: HealthInfo | null = null;
let streamUp = false;
function renderStatus(): void {
  const s = $("collect-status");
  s.classList.remove("stale", "offline");
  if (!streamUp && !health) {
    s.textContent = tr("Serveur injoignable", "Server unreachable");
    s.classList.add("offline");
    return;
  }
  const last = health?.lastSuccessAt;
  if (!last) {
    s.textContent = tr("Aucune collecte réussie pour l'instant", "No successful collection yet");
    s.classList.add("stale");
    return;
  }
  const min = Math.round((Date.now() - new Date(last).getTime()) / 60000);
  s.textContent =
    lang === "en"
      ? `Last update ${min < 1 ? "just now" : `${min} min ago`}`
      : `Dernière mise à jour ${min < 1 ? "à l'instant" : `il y a ${min} min`}`;
  s.title = `${tr("Dernière collecte réussie", "Last successful collection")} : ${new Date(last).toLocaleString(locale)}`;
  if (min > 90) s.classList.add("stale");
  if (!streamUp) {
    s.classList.add("offline");
    s.textContent += tr(" · flux déconnecté", " · stream disconnected");
  }
}
window.setInterval(renderStatus, 30000);

// ------------------------------------------------------------------ filtres
const catBox = $("category-filters");
const catBtns = CATEGORIES.map((c) => {
  const b = el("button", "chip", categoryLabel(c));
  b.setAttribute("aria-pressed", "true");
  b.addEventListener("click", () => {
    store.toggleCategory(c);
    b.setAttribute("aria-pressed", String(store.categories.has(c)));
  });
  catBox.append(b);
  return [c, b] as const;
});
const periods: [Period, () => string][] = [
  [1, () => "1 h"],
  [24, () => "24 h"],
  [168, () => tr("7 j", "7 d")],
];
const perBox = $("period-filters");
const periodBtns = periods.map(([p, label]) => {
  const b = el("button", "seg", label());
  b.setAttribute("role", "radio");
  b.setAttribute("aria-checked", String(p === store.period));
  b.addEventListener("click", () => void setPeriod(p));
  perBox.append(b);
  return [p, b] as const;
});
/** Affiche le nombre d'événements de chaque période sur son bouton (« 24 h · 445 »). */
function updatePeriodCounts(): void {
  for (const [p, b] of periodBtns) {
    const label = periods.find(([q]) => q === p)![1]();
    const n = store.countFor(p);
    b.textContent = `${label} · ${n}`;
    b.title =
      p === 168
        ? tr(`${n} événement(s) sur 7 jours`, `${n} event(s) over 7 days`)
        : p === 24
          ? tr(`${n} événement(s) sur 24 heures`, `${n} event(s) over 24 hours`)
          : tr(`${n} événement(s) sur la dernière heure`, `${n} event(s) in the last hour`);
  }
}
store.subscribe(updatePeriodCounts);
window.setInterval(updatePeriodCounts, 60000);

// ------------------------------------------------------------------ région suivie (config/focus.json)
let focusBtn: HTMLButtonElement | null = null;
let focusRegion: FocusRegion | null = null;
function updateFocusButton(): void {
  if (!focusBtn || !focusRegion) return;
  const on = store.region !== null;
  // Nombre d'événements de la région sur la période choisie, que le filtre soit actif ou non.
  const saved = store.region;
  const savedCountry = store.country;
  store.region = focusRegion.bbox;
  store.country = null;
  const n = store.countFor(store.period);
  store.region = saved;
  store.country = savedCountry;
  focusBtn.textContent = `◉ ${focusName()} · ${n}`;
  focusBtn.setAttribute("aria-pressed", String(on));
  focusBtn.title = on ? tr("Revenir au monde entier (O)", "Back to the whole world (O)") : tr(`N'afficher que : ${focusName()} (O)`, `Show only: ${focusName()} (O)`);
}
/** Nom de la région suivie dans la langue choisie. */
function focusName(): string {
  return (lang === "en" && focusRegion?.nameEn) || focusRegion?.name || "";
}
function toggleFocus(): void {
  if (!focusRegion) return;
  const on = store.region === null;
  store.setRegion(on ? focusRegion.bbox : null);
  if (on) {
    void globe.flyTo(focusRegion.view.lat, focusRegion.view.lon, 235, settings.reducedMotion ? 0 : 1800);
    if (window.innerWidth > 768) list.toggle(true); // la liste accompagne le zoom sur la région (sur ordinateur)
  }
}

// ------------------------------------------------------------------ liste des événements
const list = new EventList();
function refreshList(): void {
  const label = periods.find(([p]) => p === store.period)?.[1]() ?? "";
  const region = store.region && focusRegion ? focusName() : tr("Monde entier", "Whole world");
  const where = store.country ? `${countryName(store.country)}${store.region && focusRegion ? ` (${focusName()})` : ""}` : region;
  const cats =
    store.categories.size === CATEGORIES.length
      ? tr("toutes catégories", "all categories")
      : tr(`${store.categories.size} catégorie(s) sur ${CATEGORIES.length}`, `${store.categories.size} of ${CATEGORIES.length} categories`);
  list.update(store.visible().map((i) => i.event), `${where} · ${label} · ${cats}`, store.pinnedId);
  list.setCountries(store.countByCountry(), store.country);
  list.setCountryInfo(store.country ? gprCountryCard(store.country, gpr, ucdp) : null);
}
store.subscribe(refreshList);
window.setInterval(refreshList, 60000);
list.onCountry = (code) => {
  store.setCountry(code);
  const v = code ? globe.markers.countries.viewOf(code) : null;
  if (v) {
    if (!overview) overview = globe.saveView();
    $("btn-overview").hidden = false;
    const dist = Math.min(300, Math.max(170, 150 + v.span * 3));
    void globe.flyTo(v.lat, v.lon, dist, settings.reducedMotion ? 0 : 1600);
  }
};
gauge.onCountry = (code) => {
  list.toggle(true);
  list.onCountry(code);
};
list.onPick = (ev) => {
  if (window.innerWidth <= 768) list.toggle(false); // sur téléphone, la fiche prend la place de la liste
  void openEvent(store.get(ev.id) ?? ev, true);
};
/** Sur un écran étroit, les filtres centrés passent au-dessus de la liste : on la fait commencer sous eux. */
function placeList(): void {
  const filters = $("period-filters").getBoundingClientRect();
  const top = filters.left < 16 + 380 + 12 ? Math.round(filters.bottom + 10) : 132;
  document.body.style.setProperty("--list-top", `${top}px`);
}
window.addEventListener("resize", () => list.isOpen && placeList());
list.onToggle = (open) => {
  if (open) {
    placeList();
    refreshList();
  }
};
void api
  .focus()
  .then((f) => {
    if (!f) return;
    focusRegion = f;
    focusBtn = el("button", "chip focus-chip") as HTMLButtonElement;
    focusBtn.addEventListener("click", toggleFocus);
    $("period-filters").before(focusBtn);
    store.subscribe(updateFocusButton);
    updateFocusButton();
  })
  .catch(() => undefined);
async function setPeriod(p: Period): Promise<void> {
  periodBtns.forEach(([q, b]) => b.setAttribute("aria-checked", String(q === p)));
  const needFetch = p > store.period;
  store.setPeriod(p);
  if (needFetch) await loadEvents();
}

// ------------------------------------------------------------------ boutons et clavier
const btn = (id: string): HTMLButtonElement => $(id) as HTMLButtonElement;
function syncButtons(): void {
  btn("btn-satellite").setAttribute("aria-pressed", String(globe.isSatellite()));
  btn("btn-flat").setAttribute("aria-pressed", String(globe.getMode() === "flat"));
  btn("btn-rotate").setAttribute("aria-pressed", String(!globe.isRotationPaused()));
  btn("btn-sound").setAttribute("aria-pressed", String(settings.sound));
  btn("btn-motion").setAttribute("aria-pressed", String(settings.reducedMotion));
  $("sat-hud").hidden = !globe.isSatellite();
  const perm = "Notification" in window ? Notification.permission : "denied";
  const nb = btn("btn-notify");
  nb.setAttribute("aria-pressed", String(perm === "granted"));
  nb.title =
    perm === "granted"
      ? tr("Notifications du navigateur activées", "Browser notifications on")
      : perm === "denied"
        ? tr("Notifications bloquées par le navigateur", "Notifications blocked by the browser")
        : tr("Activer les notifications du navigateur", "Turn on browser notifications");
}
globe.onStateChange = syncButtons;

btn("btn-satellite").addEventListener("click", () => void globe.toggleSatellite());
btn("btn-flat").addEventListener("click", () => void globe.toggleFlat());
btn("btn-rotate").addEventListener("click", () => globe.toggleRotation());
btn("btn-sound").addEventListener("click", () => {
  settings.sound = !settings.sound;
  saveSettings();
  syncButtons();
});
btn("btn-motion").addEventListener("click", () => {
  settings.reducedMotion = !settings.reducedMotion;
  saveSettings();
  applyMotion();
});
btn("btn-notify").addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  // Demandé uniquement sur clic, jamais au chargement.
  if (Notification.permission === "default") await Notification.requestPermission();
  syncButtons();
});
function applyMotion(): void {
  globe.setReducedMotion(settings.reducedMotion);
  document.documentElement.classList.toggle("reduced-motion", settings.reducedMotion);
  syncButtons();
}

window.addEventListener("pointerdown", unlockAudio, { once: false });
window.addEventListener("keydown", (e) => {
  unlockAudio();
  const target = e.target as HTMLElement;
  const typing = target.closest("input, textarea, select, [contenteditable]");
  if (typing) return;
  const onControl = target.closest("button, a");
  switch (e.key) {
    case " ":
      if (onControl) return; // laisse l'espace activer le bouton
      e.preventDefault();
      globe.toggleRotation();
      break;
    case "v":
    case "V":
      void globe.toggleSatellite();
      break;
    case "o":
    case "O":
      toggleFocus();
      break;
    case "l":
    case "L":
      list.toggle();
      break;
    case "m":
    case "M":
      void globe.toggleFlat();
      break;
    case "Escape":
      if (gauge.isOpen) gauge.toggle(false);
      else if (!$("log").hidden) log.toggle(false);
      else if (!$("panel").hidden) closePanel();
      else if (list.isOpen) list.toggle(false);
      else closePanel();
      break;
    case "ArrowLeft":
      globe.nudge(-1, 0);
      e.preventDefault();
      break;
    case "ArrowRight":
      globe.nudge(1, 0);
      e.preventDefault();
      break;
    case "ArrowUp":
      globe.nudge(0, 1);
      e.preventDefault();
      break;
    case "ArrowDown":
      globe.nudge(0, -1);
      e.preventDefault();
      break;
  }
});

// Lecture des coordonnées en vue satellite.
const readout = $("sat-readout");
globe.onFrame = () => {
  if (!globe.isSatellite()) return;
  const { lat, lon } = globe.getCenterLatLon();
  const altKm = globe.getMode() === "globe" ? Math.round(((globe.getDistance() - R) / R) * 6371) : null;
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : tr("O", "W");
  readout.textContent = `${Math.abs(lat).toFixed(2)}° ${ns}  ${Math.abs(lon).toFixed(2)}° ${ew}${altKm ? `  ·  ALT ${altKm.toLocaleString(locale)} KM` : ""}`;
};

// ------------------------------------------------------------------ langue (bouton FR / EN)
const langBtn = btn("btn-lang");
function syncLang(): void {
  langBtn.textContent = lang === "en" ? "FR" : "EN";
  langBtn.title = lang === "en" ? "Passer en français" : "Switch to English";
  langBtn.setAttribute("aria-label", langBtn.title);
}
syncLang();
langBtn.addEventListener("click", () => setLang(lang === "en" ? "fr" : "en"));
onLangChange(() => {
  syncLang();
  for (const [c, b] of catBtns) b.textContent = categoryLabel(c);
  updatePeriodCounts();
  updateFocusButton();
  renderStatus();
  syncButtons();
  refreshList();
  list.render();
  log.render();
  panel.refresh();
  gauge.set(gpr);
  tip.hidden = true;
});

// ------------------------------------------------------------------ données
async function loadEvents(): Promise<void> {
  try {
    // Toujours 7 jours : les compteurs des trois périodes restent justes, quel que soit le filtre choisi.
    store.replaceAll(await api.events(168));
  } catch (err) {
    console.warn("Chargement des événements impossible", err);
  }
}

/** Tension dans les médias (GPR, chaque semaine) et sur le terrain (UCDP, chaque mois) : relues à chaque collecte. */
async function loadGpr(): Promise<void> {
  const [g, u] = await Promise.allSettled([api.gpr(), api.ucdp()]);
  // En cas d'échec, les données précédentes restent affichées.
  if (g.status === "fulfilled") gpr = g.value;
  if (u.status === "fulfilled") ucdp = u.value;
  gauge.set(gpr);
  gauge.setUcdp(ucdp);
  refreshList();
}

async function boot(): Promise<void> {
  applyMotion();
  // Le globe est prêt : on retire l'écran de démarrage sans attendre l'API.
  window.setTimeout(() => $("boot").classList.add("done"), 200);
  window.setTimeout(() => ($("boot").hidden = true), 1100);
  await loadEvents();
  try {
    const alerts = await api.alerts();
    alerts.forEach((a) => seenAlerts.add(a.id));
    log.setAll(alerts);
  } catch {
    /* journal vide */
  }
  try {
    health = await api.health();
  } catch {
    health = null;
  }
  renderStatus();
  void loadGpr();
  if (!STATIC_SITE) window.setInterval(() => void loadGpr(), 3600_000);
  const es = connectStream({
    onStatus: (up) => {
      if (polling) return;
      streamUp = up;
      renderStatus();
    },
    onMessage: (msg) => {
      streamAlive = true;
      if (msg.type === "health") {
        health = msg.health;
        renderStatus();
      } else if (msg.type === "alert") {
        if (msg.event.severity >= NOTIFY_THRESHOLD) handleAlert(msg.event);
        else store.upsert(msg.event);
      } else {
        store.upsert(msg.event);
        if (panel.openId === msg.event.id) panel.show(msg.event);
      }
    },
  });
  // Site statique (GitHub Pages) : relevé périodique d'emblée. Sinon, le serveur envoie son état dès la
  // connexion ; rien au bout de 8 s : un relais bloque le flux (tunnel Cloudflare) → relevé périodique.
  window.setTimeout(
    () => {
      if (streamAlive) return;
      es.close();
      polling = true;
      streamUp = true;
      renderStatus();
      window.setInterval(() => void poll(), POLL_MS);
      if (!STATIC_SITE) void poll();
    },
    STATIC_SITE ? 0 : 8000,
  );
}

// ------------------------------------------------------------------ repli sans flux en direct
// Le site statique ne change qu'à la fin de chaque collecte horaire : un relevé toutes les 2 min suffit.
const POLL_MS = STATIC_SITE ? 120_000 : 30_000;
let streamAlive = false;
let polling = false;
const seenAlerts = new Set<string>();

/** Relève l'état du serveur ; à la fin de chaque collecte, recharge événements et alertes. */
async function poll(): Promise<void> {
  try {
    const h = await api.health();
    const changed = h.lastRun?.finishedAt !== health?.lastRun?.finishedAt || h.lastSuccessAt !== health?.lastSuccessAt;
    health = h;
    streamUp = true;
    if (changed) {
      await loadEvents();
      void loadGpr();
      const alerts = await api.alerts();
      for (const a of alerts.slice().reverse()) {
        if (seenAlerts.has(a.id)) continue;
        seenAlerts.add(a.id);
        if (a.severity >= NOTIFY_THRESHOLD) handleAlert(a);
        else log.add(a);
      }
      if (panel.openId) {
        const open = store.get(panel.openId);
        if (open) panel.show(open);
      }
    }
  } catch {
    streamUp = false;
  }
  renderStatus();
}

void boot();
