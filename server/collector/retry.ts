export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Réessaie une opération avec un délai croissant (1 s, 2 s, 4 s…).
 * Par défaut 3 tentatives au total.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: { attempts?: number; baseMs?: number; label?: string } = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseMs ?? 1000;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (i < attempts - 1) await sleep(base * 2 ** i);
    }
  }
  const msg = last instanceof Error ? last.message : String(last);
  throw new Error(`${opts.label ?? "opération"} : échec après ${attempts} tentatives (${msg})`);
}

/** fetch avec délai maximum et contrôle du statut HTTP. */
export async function fetchOk(url: string, init: RequestInit = {}, timeoutMs = 20000): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${new URL(url).host}`);
  return res;
}
