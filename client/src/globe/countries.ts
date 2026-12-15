import * as THREE from "three";
import countriesTopo from "world-atlas/countries-110m.json";
import { R, planePos, spherePos } from "./geo";
import { MORPH_GLSL, shared } from "./shaders";
import { findCountry, loadCountries } from "../../../shared/countryShapes";

/**
 * Contours des pays touchés par l'actualité, allumés dans la couleur de leur événement le plus grave.
 * Remplace les grands halos, qui s'additionnaient en taches blanches illisibles sur les zones chargées.
 */
export class CountryLayer {
  readonly lines: THREE.LineSegments;
  private readonly countries = loadCountries(countriesTopo);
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
    const k = findCountry(this.countries, lat, lon);
    this.cache.set(key, k);
    return k;
  }

  /** Code ISO à 2 lettres du pays contenant le point, ou "" (en mer, ou territoire sans code). */
  codeAt(lat: number, lon: number): string {
    const k = this.countryAt(lat, lon);
    return k >= 0 ? this.countries[k]!.code : "";
  }

  /** Centre et étendue du territoire principal d'un pays (code ISO à 2 lettres), pour y zoomer. */
  viewOf(code: string): { lat: number; lon: number; span: number } | null {
    return this.countries.find((c) => c.code === code)?.view ?? null;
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
          // Couleur de gravité telle quelle, en mélange normal (pas additif) : le rouge sombre reste rouge sur le fond bleu.
          gl_FragColor = vec4(vState.rgb, min(1.0, k * 1.6) * pulse * mix(0.05, 1.0, front));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
  }
}
