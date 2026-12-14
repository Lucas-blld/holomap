import * as THREE from "three";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { FeatureCollection, Position } from "geojson";
import countriesTopo from "world-atlas/countries-110m.json";
import { R, planePos, spherePos } from "./geo";
import { MORPH_GLSL, shared } from "./shaders";

type CountriesTopology = Topology<{ countries: GeometryCollection }>;

interface Country {
  rings: Position[][];
  /** Polygones (anneau extérieur + trous) pour le test d'appartenance. */
  polys: Position[][][];
  bbox: [number, number, number, number];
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

function loadCountries(): Country[] {
  const topo = countriesTopo as unknown as CountriesTopology;
  const fc = feature(topo, topo.objects.countries) as FeatureCollection;
  const out: Country[] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys: Position[][][] = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    if (!polys.length) continue;
    let minLon = 180, minLat = 90, maxLon = -180, maxLat = -90;
    for (const poly of polys)
      for (const p of poly[0]!) {
        minLon = Math.min(minLon, p[0]!); maxLon = Math.max(maxLon, p[0]!);
        minLat = Math.min(minLat, p[1]!); maxLat = Math.max(maxLat, p[1]!);
      }
    out.push({ rings: polys.flat(), polys, bbox: [minLon, minLat, maxLon, maxLat] });
  }
  return out;
}

/**
 * Contours des pays touchés par l'actualité, allumés dans la couleur de leur événement le plus grave.
 * Remplace les grands halos, qui s'additionnaient en taches blanches illisibles sur les zones chargées.
 */
export class CountryLayer {
  readonly lines: THREE.LineSegments;
  private readonly countries = loadCountries();
  private readonly state: THREE.DataTexture;
  private readonly data: Float32Array;
  private readonly cache = new Map<string, number>();

  constructor() {
    const n = this.countries.length;
    this.data = new Float32Array(n * 4);
    this.state = new THREE.DataTexture(this.data, n, 1, THREE.RGBAFormat, THREE.FloatType);
    this.state.needsUpdate = true;

    const sphere: number[] = [];
    const plane: number[] = [];
    const idx: number[] = [];
    const v = new THREE.Vector3();
    const push = (lat: number, lon: number, k: number): void => {
      spherePos(lat, lon, R * 1.0045, v);
      sphere.push(v.x, v.y, v.z);
      planePos(lat, lon, v, 0.4);
      plane.push(v.x, v.y, v.z);
      idx.push(k);
    };
    this.countries.forEach((c, k) => {
      for (const ring of c.rings) {
        for (let i = 0; i < ring.length - 1; i++) {
          const p = ring[i]!, q = ring[i + 1]!;
          if (Math.abs(q[0]! - p[0]!) > 180) continue;
          const steps = Math.max(1, Math.ceil(Math.max(Math.abs(q[0]! - p[0]!), Math.abs(q[1]! - p[1]!)) / 2));
          for (let s = 0; s < steps; s++) {
            const t0 = s / steps, t1 = (s + 1) / steps;
            push(p[1]! + (q[1]! - p[1]!) * t0, p[0]! + (q[0]! - p[0]!) * t0, k);
            push(p[1]! + (q[1]! - p[1]!) * t1, p[0]! + (q[0]! - p[0]!) * t1, k);
          }
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(sphere, 3));
    g.setAttribute("aPlane", new THREE.Float32BufferAttribute(plane, 3));
    g.setAttribute("aIdx", new THREE.Float32BufferAttribute(idx, 1));
    this.lines = new THREE.LineSegments(g, this.material(n));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 4;
  }

  /** Indice du pays contenant le point, ou -1 (en mer). Tolère un point posé juste au large de la côte. */
  countryAt(lat: number, lon: number): number {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const probe = (la: number, lo: number): number =>
      this.countries.findIndex(
        (c) =>
          lo >= c.bbox[0] && lo <= c.bbox[2] && la >= c.bbox[1] && la <= c.bbox[3] &&
          c.polys.some((poly) => inRing(lo, la, poly[0]!) && !poly.slice(1).some((h) => inRing(lo, la, h))),
      );
    let k = probe(lat, lon);
    for (const [dl, dn] of [[0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]] as const) {
      if (k >= 0) break;
      k = probe(lat + dl, lon + dn);
    }
    this.cache.set(key, k);
    return k;
  }

  /** lit : pour chaque pays, couleur et intensité (0..1). */
  set(lit: Map<number, { color: THREE.Color; intensity: number; pulse: boolean }>): void {
    this.data.fill(0);
    for (const [k, s] of lit) {
      // Signe de l'intensité : négatif = pas de pulsation.
      this.data.set([s.color.r, s.color.g, s.color.b, s.pulse ? s.intensity : -s.intensity], k * 4);
    }
    this.state.needsUpdate = true;
  }

  setPulse(on: boolean): void {
    (this.lines.material as THREE.ShaderMaterial).uniforms.uPulse!.value = on ? 1 : 0;
  }

  private material(n: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { ...shared, uState: { value: this.state }, uCount: { value: n }, uPulse: { value: 1 } },
      vertexShader: /* glsl */ `
        ${MORPH_GLSL}
        attribute float aIdx;
        uniform sampler2D uState;
        uniform float uCount;
        varying vec4 vState;
        varying float vFacing;
        void main() {
          vState = texture2D(uState, vec2((aIdx + 0.5) / uCount, 0.5));
          vec3 p = morphPos(position);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vec3 n = normalize(normalMatrix * morphNormal(position));
          vFacing = dot(n, normalize(-mv.xyz));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uPulse;
        varying vec4 vState;
        varying float vFacing;
        void main() {
          float k = abs(vState.a);
          if (k < 0.01) discard;
          float pulse = vState.a > 0.0 ? mix(1.0, 0.75 + 0.25 * sin(uTime * 2.4), uPulse) : 1.0;
          float front = smoothstep(-0.1, 0.25, vFacing);
          gl_FragColor = vec4(vState.rgb * 1.6, k * pulse * mix(0.05, 1.0, front));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }
}
