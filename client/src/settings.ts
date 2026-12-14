const KEY = "holomap.settings";

interface Settings {
  reducedMotion: boolean;
  sound: boolean;
}

function load(): Settings {
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Settings>;
      return { reducedMotion: s.reducedMotion ?? prefersReduced, sound: s.sound ?? true };
    }
  } catch {
    /* stockage indisponible : valeurs par défaut */
  }
  return { reducedMotion: prefersReduced, sound: true };
}

export const settings: Settings = load();

export function saveSettings(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* ignoré */
  }
}

// --- Son discret synthétisé (aucun fichier audio) ---
let ctx: AudioContext | null = null;

export function unlockAudio(): void {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
}

export function playAlertSound(severity: number): void {
  if (!settings.sound || !ctx || ctx.state !== "running") return;
  const now = ctx.currentTime;
  const notes = severity >= 5 ? [880, 660, 880] : [740, 988];
  notes.forEach((f, i) => {
    const o = ctx!.createOscillator();
    const g = ctx!.createGain();
    o.type = "sine";
    o.frequency.value = f;
    const t = now + i * 0.13;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.06, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(ctx!.destination);
    o.start(t);
    o.stop(t + 0.25);
  });
}
