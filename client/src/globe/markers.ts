import * as THREE from "three";
import type { NewsEvent, Severity } from "../../../shared/types";
import { R, planePos, spherePos } from "./geo";
import { beamMaterial, markerDotMaterial, morphAt, ringMaterial } from "./shaders";
import { CountryLayer } from "./countries";

export const SEVERITY_COLORS: Record<Severity, string> = {
  1: "#00e5ff",
  2: "#00e5ff",
  3: "#ffe500",
  4: "#f7931e",
  5: "#b31b0c",
};

/** Contour des pays qui n'ont que des événements « Information ». */
const INFO_OUTLINE = "#3f6478";

export interface MarkerItem {
  event: NewsEvent;
  /** Opacité liée à l'âge de l'événement (0..1). */
  alpha: number;
}

const MAX = 2000;
const Z = new THREE.Vector3(0, 0, 1);
const Y = new THREE.Vector3(0, 1, 0);

export class MarkerLayer {
  readonly group = new THREE.Group();
  private items: MarkerItem[] = [];
  private sphere: THREE.Vector3[] = [];
  private plane: THREE.Vector3[] = [];
  /** Positions et normales courantes, pour le picking. */
  private current: { p: THREE.Vector3; n: THREE.Vector3 }[] = [];
  private selectedId: string | null = null;

  private dots: THREE.Points;
  private rings: THREE.InstancedMesh;
  private beams: THREE.InstancedMesh;
  private beamIndex: number[] = [];
  private ringMat = ringMaterial();
  /** Contours lumineux des pays touchés : c'est le pays qui s'allume, plus de grand halo autour du point. */
  readonly countries = new CountryLayer();

  constructor() {
    this.dots = new THREE.Points(new THREE.BufferGeometry(), markerDotMaterial());
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 6;

    const ringGeo = new THREE.PlaneGeometry(1, 1);
    ringGeo.setAttribute("aColor", new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3));
    ringGeo.setAttribute("aAlpha", new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1));
    ringGeo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1));
    this.rings = new THREE.InstancedMesh(ringGeo, this.ringMat, MAX);
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 5;
    this.rings.count = 0;

    const beamGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 8, 1, true);
    beamGeo.translate(0, 0.5, 0);
    beamGeo.setAttribute("aColor", new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3));
    beamGeo.setAttribute("aAlpha", new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1));
    this.beams = new THREE.InstancedMesh(beamGeo, beamMaterial(), MAX);
    this.beams.frustumCulled = false;
    this.beams.renderOrder = 7;
    this.beams.count = 0;

    this.group.add(this.countries.lines, this.rings, this.dots, this.beams);
  }

  setPulse(on: boolean): void {
    this.ringMat.uniforms.uPulse!.value = on ? 1 : 0;
    this.countries.setPulse(on);
  }

  /** Allume chaque pays dans la couleur de son événement le plus grave ; le pays de l'événement ouvert ressort. */
  private refreshCountries(): void {
    const best = new Map<number, { sev: Severity; alpha: number; sel: boolean }>();
    for (const it of this.items) {
      const k = this.countries.countryAt(it.event.lat, it.event.lon);
      if (k < 0) continue;
      const sel = it.event.id === this.selectedId;
      const cur = best.get(k);
      if (!cur || it.event.severity > cur.sev || (it.event.severity === cur.sev && it.alpha > cur.alpha)) {
        best.set(k, { sev: it.event.severity, alpha: Math.max(it.alpha, cur?.alpha ?? 0), sel: sel || (cur?.sel ?? false) });
      } else {
        cur.alpha = Math.max(cur.alpha, it.alpha);
        cur.sel ||= sel;
      }
    }
    const lit = new Map<number, { color: THREE.Color; intensity: number; pulse: boolean }>();
    for (const [k, b] of best) {
      const intensity = b.sel ? 1 : Math.min(1, (0.35 + b.sev * 0.12) * (0.4 + 0.6 * b.alpha));
      // Pays « Information » : contour bleu ardoise discret ; seuls jaune, orange et rouge ressortent.
      const color = new THREE.Color(b.sev >= 3 || b.sel ? SEVERITY_COLORS[b.sev] : INFO_OUTLINE);
      lit.set(k, { color, intensity, pulse: b.sev >= 4 || b.sel });
    }
    this.countries.set(lit);
  }

  setItems(items: MarkerItem[]): void {
    this.items = items.slice(0, MAX);
    const n = this.items.length;
    this.sphere = [];
    this.plane = [];
    this.current = [];
    this.beamIndex = [];
    const pos = new Float32Array(n * 3);
    const pl = new Float32Array(n * 3);
    const ringColor = this.rings.geometry.getAttribute("aColor") as THREE.InstancedBufferAttribute;
    const ringPhase = this.rings.geometry.getAttribute("aPhase") as THREE.InstancedBufferAttribute;
    const beamColor = this.beams.geometry.getAttribute("aColor") as THREE.InstancedBufferAttribute;
    const c = new THREE.Color();
    this.items.forEach((it, i) => {
      const s = spherePos(it.event.lat, it.event.lon, R * 1.006);
      const p = planePos(it.event.lat, it.event.lon, new THREE.Vector3(), 0.8);
      this.sphere.push(s);
      this.plane.push(p);
      this.current.push({ p: s.clone(), n: s.clone().normalize() });
      pos.set([s.x, s.y, s.z], i * 3);
      pl.set([p.x, p.y, p.z], i * 3);
      c.set(SEVERITY_COLORS[it.event.severity]);
      ringColor.setXYZ(i, c.r, c.g, c.b);
      ringPhase.setX(i, (i * 0.37) % 1);
      if (it.event.severity >= 4) {
        const b = this.beamIndex.length;
        this.beamIndex.push(i);
        beamColor.setXYZ(b, c.r, c.g, c.b);
      }
    });
    ringColor.needsUpdate = true;
    ringPhase.needsUpdate = true;
    beamColor.needsUpdate = true;

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aPlane", new THREE.BufferAttribute(pl, 3));
    g.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(new Float32Array(n), 1));
    this.dots.geometry.dispose();
    this.dots.geometry = g;
    this.rings.count = n;
    this.beams.count = this.beamIndex.length;
    this.refreshStyle();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.refreshStyle();
  }

  private refreshStyle(): void {
    const g = this.dots.geometry;
    const color = g.getAttribute("aColor") as THREE.BufferAttribute;
    const size = g.getAttribute("aSize") as THREE.BufferAttribute;
    const alpha = g.getAttribute("aAlpha") as THREE.BufferAttribute;
    const ringAlpha = this.rings.geometry.getAttribute("aAlpha") as THREE.InstancedBufferAttribute;
    const beamAlpha = this.beams.geometry.getAttribute("aAlpha") as THREE.InstancedBufferAttribute;
    const c = new THREE.Color();
    // Points empilés au même endroit (« Israel », « Iran »…) : en fondu additif, ils formaient une tache
    // blanche. Seul le plus grave (puis le plus récent) de chaque emplacement brille pleinement.
    const lead = new Map<string, number>();
    this.items.forEach((it, i) => {
      const key = `${Math.round(it.event.lat * 2)},${Math.round(it.event.lon * 2)}`;
      const j = lead.get(key);
      const o = j === undefined ? null : this.items[j]!;
      if (!o || it.event.severity > o.event.severity || (it.event.severity === o.event.severity && it.alpha > o.alpha)) lead.set(key, i);
    });
    const leaders = new Set(lead.values());
    this.items.forEach((it, i) => {
      const sel = it.event.id === this.selectedId;
      const stack = sel || leaders.has(i) ? 1 : 0.06;
      c.set(SEVERITY_COLORS[it.event.severity]);
      color.setXYZ(i, c.r, c.g, c.b);
      // Petits points nets : sur une zone chargée, les grands halos s'additionnaient en tache blanche.
      size.setX(i, (1.3 + it.event.severity * 0.4) * (sel ? 2.2 : 1));
      alpha.setX(i, sel ? 1 : (0.35 + 0.65 * it.alpha) * stack);
      // Anneaux discrets, seulement à partir de « Notable ».
      ringAlpha.setX(i, sel ? 1 : it.event.severity >= 3 ? it.alpha * (0.12 + (it.event.severity - 3) * 0.1) * (stack < 1 ? 0 : 1) : 0);
    });
    this.beamIndex.forEach((i, b) => {
      const it = this.items[i]!;
      beamAlpha.setX(b, it.event.id === this.selectedId ? 1 : leaders.has(i) ? it.alpha * 0.45 : 0);
    });
    this.refreshCountries();
    color.needsUpdate = size.needsUpdate = alpha.needsUpdate = true;
    ringAlpha.needsUpdate = true;
    beamAlpha.needsUpdate = true;
  }

  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private sc = new THREE.Vector3();
  private sn = new THREE.Vector3();

  /** Met à jour positions et orientations selon l'avancement du morphing. */
  update(globalMorph: number): void {
    this.items.forEach((it, i) => {
      const s = this.sphere[i]!;
      const pl = this.plane[i]!;
      const m = morphAt(globalMorph, pl.x);
      const cur = this.current[i]!;
      cur.p.copy(s).lerp(pl, m);
      this.sn.copy(s).normalize();
      cur.n.copy(this.sn).lerp(Z, m).normalize();
      const sel = it.event.id === this.selectedId;
      const size = sel ? 16 : 3 + it.event.severity * 1.4;
      this.q.setFromUnitVectors(Z, cur.n);
      this.sc.set(size, size, size);
      this.m4.compose(this.sn.copy(cur.p).addScaledVector(cur.n, 0.25), this.q, this.sc);
      this.rings.setMatrixAt(i, this.m4);
    });
    this.beamIndex.forEach((i, b) => {
      const it = this.items[i]!;
      const cur = this.current[i]!;
      const len = (8 + it.event.severity * 6) * (1 - 0.6 * globalMorph);
      this.q.setFromUnitVectors(Y, cur.n);
      this.sc.set(0.22, len, 0.22);
      this.m4.compose(cur.p, this.q, this.sc);
      this.beams.setMatrixAt(b, this.m4);
    });
    this.rings.instanceMatrix.needsUpdate = true;
    this.beams.instanceMatrix.needsUpdate = true;
  }

  /** Retourne l'événement le plus proche du pointeur (en pixels), s'il est visible. */
  pick(camera: THREE.Camera, x: number, y: number, width: number, height: number, radiusPx = 18): NewsEvent | null {
    let best: NewsEvent | null = null;
    let bestD = radiusPx * radiusPx;
    const v = new THREE.Vector3();
    const toCam = new THREE.Vector3();
    this.items.forEach((it, i) => {
      const cur = this.current[i]!;
      toCam.copy(camera.position).sub(cur.p).normalize();
      if (cur.n.dot(toCam) < 0.05) return; // face cachée
      v.copy(cur.p).project(camera);
      if (v.z > 1) return;
      const sx = ((v.x + 1) / 2) * width;
      const sy = ((1 - v.y) / 2) * height;
      const d = (sx - x) ** 2 + (sy - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = it.event;
      }
    });
    return best;
  }

  /** Position courante (monde) d'un événement affiché. */
  positionOf(id: string): THREE.Vector3 | null {
    const i = this.items.findIndex((it) => it.event.id === id);
    return i >= 0 ? this.current[i]!.p.clone() : null;
  }
}
