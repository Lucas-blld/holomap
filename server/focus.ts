import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fold } from "./collector/severity";

/** Région suivie de près (config/focus.json). */
const FocusFile = z.object({
  name: z.string(),
  nameEn: z.string().optional(),
  countries: z.array(z.string()).default([]),
  gdelt: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  bbox: z.object({ minLat: z.number(), maxLat: z.number(), minLon: z.number(), maxLon: z.number() }),
  view: z.object({ lat: z.number(), lon: z.number() }),
  gdeltSlots: z.number().int().min(0).default(40),
});
export type Focus = z.infer<typeof FocusFile>;

export function loadFocus(configDir: string): Focus | null {
  try {
    return FocusFile.parse(JSON.parse(fs.readFileSync(path.join(configDir, "focus.json"), "utf8")));
  } catch {
    return null;
  }
}

/** Un texte parle-t-il de la région ? (mots-clés, en début de mot, accents ignorés) */
export function mentionsFocus(focus: Focus | null, text: string): boolean {
  if (!focus) return false;
  const t = ` ${fold(text)} `;
  return focus.keywords.some((k) => new RegExp(`[^a-z0-9]${fold(k).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(t));
}

/** Des coordonnées tombent-elles dans la région ? */
export function inFocus(focus: Focus | null, lat: number, lon: number): boolean {
  if (!focus) return false;
  const b = focus.bbox;
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}
