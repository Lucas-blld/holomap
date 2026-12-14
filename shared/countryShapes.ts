/**
 * Découpage des pays de la carte world-atlas (1/110 000 000), commun au globe et au serveur :
 * le pays d'un point est le même partout (globe allumé, choix du pays, données UCDP).
 */
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { FeatureCollection, Position } from "geojson";
import { ISO_NAME_TO_A2, ISO_NUM_TO_A2 } from "./iso";

export type CountriesTopology = Topology<{ countries: GeometryCollection }>;

export interface Country {
  /** Code ISO à 2 lettres (comme ceux des événements), ou "" si inconnu. */
  code: string;
  rings: Position[][];
  /** Polygones (anneau extérieur + trous) pour le test d'appartenance. */
  polys: Position[][][];
  bbox: [number, number, number, number];
  /** Centre et étendue (en degrés) du plus grand polygone : pour cadrer le pays. */
  view: { lat: number; lon: number; span: number };
}

/** Anneau contenant le point (règle pair-impair, en lon/lat). */
function inRing(lon: number, lat: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]!, yi = ring[i]![1]!, xj = ring[j]![0]!, yj = ring[j]![1]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function loadCountries(topoJson: unknown): Country[] {
  const topo = topoJson as CountriesTopology;
  const fc = feature(topo, topo.objects.countries) as FeatureCollection;
  const out: Country[] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys: Position[][][] = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    if (!polys.length) continue;
    let minLon = 180, minLat = 90, maxLon = -180, maxLat = -90;
    let view = { lat: 0, lon: 0, span: 0 };
    let best = -1;
    for (const poly of polys) {
      let a = 180, b = 90, c = -180, d = -90;
      for (const p of poly[0]!) {
        a = Math.min(a, p[0]!); c = Math.max(c, p[0]!);
        b = Math.min(b, p[1]!); d = Math.max(d, p[1]!);
      }
      minLon = Math.min(minLon, a); maxLon = Math.max(maxLon, c);
      minLat = Math.min(minLat, b); maxLat = Math.max(maxLat, d);
      const area = (c - a) * (d - b);
      if (area > best) {
        best = area;
        view = { lat: (b + d) / 2, lon: (a + c) / 2, span: Math.max(c - a, d - b) };
      }
    }
    const name = String((f.properties as { name?: string } | null)?.name ?? "");
    const code = (f.id !== undefined ? ISO_NUM_TO_A2[String(f.id)] : ISO_NAME_TO_A2[name]) ?? "";
    out.push({ code, rings: polys.flat(), polys, bbox: [minLon, minLat, maxLon, maxLat], view });
  }
  return out;
}

/** Indice du pays contenant le point, ou -1 (en mer). Tolère un point posé juste au large de la côte. */
export function findCountry(countries: Country[], lat: number, lon: number): number {
  const probe = (la: number, lo: number): number =>
    countries.findIndex(
      (c) =>
        lo >= c.bbox[0] && lo <= c.bbox[2] && la >= c.bbox[1] && la <= c.bbox[3] &&
        c.polys.some((poly) => inRing(lo, la, poly[0]!) && !poly.slice(1).some((h) => inRing(lo, la, h))),
    );
  let k = probe(lat, lon);
  for (const [dl, dn] of [[0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]] as const) {
    if (k >= 0) break;
    k = probe(lat + dl, lon + dn);
  }
  return k;
}
