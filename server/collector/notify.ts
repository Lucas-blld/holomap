import { NOTIFY_THRESHOLD, type NewsEvent } from "../../shared/types";

/** Une alerte n'est plus pertinente au-delà de ce délai après l'événement. */
export const MAX_ALERT_AGE_MS = 12 * 3600_000;

/**
 * Filtre de notification : gravité ≥ 3, pas encore notifié, et suffisamment récent.
 * Les gravités 1-2 apparaissent seulement sur le globe.
 */
export function shouldNotify(
  ev: Pick<NewsEvent, "severity" | "occurredAt">,
  notYetAlerted: boolean,
  now = Date.now(),
): boolean {
  if (!notYetAlerted) return false;
  if (ev.severity < NOTIFY_THRESHOLD) return false;
  const age = now - new Date(ev.occurredAt).getTime();
  return Number.isFinite(age) && age <= MAX_ALERT_AGE_MS;
}
