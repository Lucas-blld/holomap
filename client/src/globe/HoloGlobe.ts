import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { MAP_HALF_H, MAP_HALF_W, R, dirToLatLon, planePos, planeToLatLon, spherePos } from "./geo";
import { buildBorders, buildCoreSphere, buildGraticule, buildLandPoints, buildOrbit } from "./geometry";
import {
  HoloPassShader,
  atmosphereMaterial,
  coreMaterial,
  holoLineMaterial,
  landPointsMaterial,
  orbitMaterial,
  shared,
} from "./shaders";
import { MarkerLayer } from "./markers";
import type { NewsEvent } from "../../../shared/types";

export type ViewMode = "globe" | "flat";

interface Anim {
  start: number;
  duration: number;
  ease: (t: number) => number;
  step: (t: number) => void;
  resolve: () => void;
}

const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeInOutSine = (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2;

const DEFAULT_DIST = 330;
const MIN_DIST = R * 1.22;
const MAX_DIST = R * 7;

/** Distance de départ : plus loin en portrait pour que le globe tienne en largeur. */
function fitDistance(aspect: number): number {
  return Math.min(MAX_DIST, DEFAULT_DIST * Math.max(1, 0.95 / aspect));
}

export interface SavedView {
  mode: ViewMode;
  position: THREE.Vector3;
  target: THREE.Vector3;
}

export class HoloGlobe {
  readonly markers = new MarkerLayer();
  readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly holoPass: ShaderPass;
  private readonly root = new THREE.Group();
  private readonly orbits = new THREE.Group();
  private readonly orbitMats: THREE.ShaderMaterial[] = [];
  private atmosphere!: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly timer = new THREE.Timer();
  private readonly isMobile: boolean;

  private anims: Anim[] = [];
  private mode: ViewMode = "globe";
  private satellite = false;
  private satelliteSaved: SavedView | null = null;
  private rotationPaused = false;
  private panelOpen = false;
  private reducedMotion = false;
  private interacting = false;
  private lastInteraction = -Infinity;
  private nextGlitch = 4;
  private glitchUntil = 0;
  private frameTimes: number[] = [];
  private pixelRatio: number;

  /** Rappels pour l'interface. */
  onHover: (ev: NewsEvent | null, x: number, y: number) => void = () => {};
  onSelect: (ev: NewsEvent) => void = () => {};
  onFrame: () => void = () => {};
  onStateChange: () => void = () => {};

  constructor(private readonly container: HTMLElement) {
    this.isMobile = window.matchMedia("(max-width: 768px), (pointer: coarse)").matches;
    this.pixelRatio = Math.min(window.devicePixelRatio, this.isMobile ? 1.5 : 2);

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(0x000000, 1);
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.setAttribute("aria-label", "Globe holographique interactif");
    this.renderer.domElement.setAttribute("role", "img");

    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
    const aspect = (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight);
    this.camera.position.copy(spherePos(25, 10, fitDistance(aspect)));

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.rotateSpeed = 0.45;
    this.controls.zoomSpeed = 0.7;
    this.controls.enablePan = false;
    this.controls.minDistance = MIN_DIST;
    this.controls.maxDistance = MAX_DIST;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.addEventListener("start", () => {
      this.interacting = true;
      this.lastInteraction = performance.now();
    });
    this.controls.addEventListener("end", () => {
      this.interacting = false;
      this.lastInteraction = performance.now();
    });

    this.scene.add(this.root);
    this.buildWorld();
    this.root.add(this.markers.group);

    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: this.isMobile ? 0 : 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.3, 0.4, 0.22);
    this.composer.addPass(this.bloom);
    this.holoPass = new ShaderPass(HoloPassShader);
    this.composer.addPass(this.holoPass);
    this.composer.addPass(new OutputPass());

    this.bindPointer();
    window.addEventListener("resize", () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop((ts) => this.frame(ts));
  }

  // ---------------------------------------------------------------- monde
  private buildWorld(): void {
    const cyan = new THREE.Color("#00e5ff");
    const electric = new THREE.Color("#2f7bff");
    // Côtes et frontières sombres et mates (ardoise) : le fluo rendait la carte illisible sur le bleu.
    const coastColor = new THREE.Color("#3a5566");
    const borderColor = new THREE.Color("#2a3d4a");

    const core = new THREE.Mesh(buildCoreSphere(), coreMaterial());
    core.renderOrder = 0;
    this.root.add(core);

    const grid = new THREE.LineSegments(buildGraticule(15), holoLineMaterial(electric, 0.05));
    grid.renderOrder = 1;
    grid.frustumCulled = false;
    this.root.add(grid);

    const { borders, coasts } = buildBorders();
    const coastLines = new THREE.LineSegments(coasts, holoLineMaterial(coastColor, 0.8));
    const borderLines = new THREE.LineSegments(borders, holoLineMaterial(borderColor, 0.7));
    coastLines.frustumCulled = borderLines.frustumCulled = false;
    coastLines.renderOrder = borderLines.renderOrder = 2;
    this.root.add(coastLines, borderLines);

    const land = new THREE.Points(buildLandPoints(this.isMobile ? 1.1 : 0.8), landPointsMaterial(cyan, this.isMobile ? 1.6 : 1.35));
    land.frustumCulled = false;
    land.renderOrder = 3;
    this.root.add(land);

    this.atmosphere = new THREE.Mesh(new THREE.SphereGeometry(R * 1.13, 64, 48), atmosphereMaterial());
    this.atmosphere.renderOrder = -1;
    this.root.add(this.atmosphere);

    const tilts: [number, number, number, string][] = [
      [R * 1.32, 0.35, 0.1, "#00e5ff"],
      [R * 1.48, -0.5, 0.6, "#2f7bff"],
      [R * 1.64, 0.15, -0.9, "#00e5ff"],
    ];
    for (const [radius, tx, tz, color] of tilts) {
      const mat = orbitMaterial(new THREE.Color(color));
      const ring = new THREE.Line(buildOrbit(radius), mat);
      ring.rotation.set(tx, 0, tz);
      ring.renderOrder = 4;
      this.orbitMats.push(mat);
      const holder = new THREE.Group();
      holder.add(ring);
      this.orbits.add(holder);
    }
    this.root.add(this.orbits);

    // Champ d'étoiles très discret.
    const stars: number[] = [];
    for (let i = 0; i < 1800; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(1800 + Math.random() * 1500);
      stars.push(v.x, v.y, v.z);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(stars, 3));
    const starMat = new THREE.PointsMaterial({ color: 0x3a6a90, size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.6 });
    this.scene.add(new THREE.Points(sg, starMat));
  }

  // ---------------------------------------------------------------- boucle
  private frame(ts: number): void {
    this.timer.update(ts);
    const dt = Math.min(this.timer.getDelta(), 0.1);
    const t = this.timer.getElapsed();
    shared.uTime.value = t;
    this.holoPass.uniforms.uTime!.value = t;

    this.runAnims();
    this.updateGlitch(t);

    const morph = shared.uMorph.value;
    const fade = 1 - morph;
    this.atmosphere.material.uniforms.uFade!.value = fade;
    this.atmosphere.visible = fade > 0.01;
    this.orbits.visible = fade > 0.01;
    this.orbitMats.forEach((m) => (m.uniforms.uFade!.value = fade));
    if (!this.reducedMotion) {
      this.orbits.children.forEach((o, i) => (o.rotation.y += dt * (0.03 + i * 0.015) * (i % 2 ? -1 : 1)));
    }

    // Décalage horizontal de la vue (fiche ouverte à droite), interpolé en douceur.
    if (this.viewShift.distanceTo(this.viewShiftTarget) > 0.5) {
      this.viewShift.lerp(this.viewShiftTarget, Math.min(1, dt * 6));
      this.applyViewShift();
    }

    this.controls.autoRotate = this.shouldAutoRotate();
    if (this.mode === "flat") this.clampFlatTarget();
    this.controls.update(dt);
    this.markers.update(morph);
    this.onFrame();
    this.composer.render(dt);
    this.adaptQuality(dt);
  }

  private shouldAutoRotate(): boolean {
    return (
      this.mode === "globe" &&
      !this.satellite &&
      !this.rotationPaused &&
      !this.panelOpen &&
      !this.reducedMotion &&
      this.anims.length === 0 &&
      !this.isUserInteracting(15000)
    );
  }

  private updateGlitch(t: number): void {
    if (this.reducedMotion) {
      shared.uGlitch.value = 0;
      this.holoPass.uniforms.uGlitch!.value = 0;
      return;
    }
    if (t > this.nextGlitch) {
      this.glitchUntil = t + 0.06 + Math.random() * 0.16;
      this.nextGlitch = t + 3 + Math.random() * 7;
      shared.uGlitchY.value = (Math.random() * 2 - 1) * R;
      shared.uGlitch.value = 0.3 + Math.random() * 0.7;
    }
    const active = t < this.glitchUntil;
    if (!active) shared.uGlitch.value = 0;
    this.holoPass.uniforms.uGlitch!.value = active ? shared.uGlitch.value * 0.6 : 0;
  }

  /** Baisse la résolution si le rendu n'arrive pas à suivre (~60 i/s visé). */
  private adaptQuality(dt: number): void {
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 120) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes = [];
    if (avg > 1 / 45 && this.pixelRatio > 0.75) {
      this.pixelRatio = Math.max(0.75, this.pixelRatio - 0.25);
      this.resize();
    }
  }

  private resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    // Bloom à résolution réduite (encore plus sur mobile).
    const bloomScale = this.isMobile ? 0.35 : 0.5;
    this.bloom.setSize(Math.round(w * this.pixelRatio * bloomScale), Math.round(h * this.pixelRatio * bloomScale));
    this.holoPass.uniforms.uRes!.value.set(w * this.pixelRatio, h * this.pixelRatio);
    shared.uPixelRatio.value = this.pixelRatio;
    this.camera.aspect = w / h;
    this.applyViewShift();
  }

  private viewShift = new THREE.Vector2();
  private viewShiftTarget = new THREE.Vector2();

  private applyViewShift(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (this.viewShift.length() < 0.5) this.camera.clearViewOffset();
    else this.camera.setViewOffset(w, h, this.viewShift.x, this.viewShift.y, w, h);
    this.camera.updateProjectionMatrix();
  }

  /** Décale le centre de la vue : x vers la gauche, y vers le haut, en pixels (0, 0 = centré). */
  setViewShift(x: number, y = 0): void {
    this.viewShiftTarget.set(x, y);
  }

  // ---------------------------------------------------------------- pointeur
  private bindPointer(): void {
    const el = this.renderer.domElement;
    let downX = 0, downY = 0, downAt = 0;
    el.addEventListener("pointermove", (e) => {
      if (e.buttons) return this.onHover(null, 0, 0);
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const ev = this.markers.pick(this.camera, x, y, rect.width, rect.height);
      el.style.cursor = ev ? "pointer" : "grab";
      this.onHover(ev, e.clientX, e.clientY);
    });
    el.addEventListener("pointerleave", () => this.onHover(null, 0, 0));
    el.addEventListener("pointerdown", (e) => {
      downX = e.clientX;
      downY = e.clientY;
      downAt = performance.now();
      this.lastInteraction = performance.now();
    });
    el.addEventListener("pointerup", (e) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved > 6 || performance.now() - downAt > 500) return;
      const rect = el.getBoundingClientRect();
      const ev = this.markers.pick(this.camera, e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, e.pointerType === "touch" ? 28 : 18);
      if (ev) this.onSelect(ev);
    });
    el.addEventListener("wheel", () => (this.lastInteraction = performance.now()), { passive: true });
  }

  /** Vrai si l'utilisateur manipule le globe en ce moment (ou l'a fait très récemment). */
  isUserInteracting(windowMs = 2500): boolean {
    return this.interacting || performance.now() - this.lastInteraction < windowMs;
  }

  // ---------------------------------------------------------------- animations
  private animate(duration: number, step: (t: number) => void, ease = easeInOutCubic): Promise<void> {
    const ms = this.reducedMotion ? Math.min(duration, 250) : duration;
    return new Promise((resolve) => {
      this.anims.push({ start: performance.now(), duration: ms, ease, step, resolve });
      this.controls.enabled = false;
    });
  }

  private runAnims(): void {
    if (!this.anims.length) return;
    const now = performance.now();
    this.anims = this.anims.filter((a) => {
      const t = Math.min(1, (now - a.start) / a.duration);
      a.step(a.ease(t));
      if (t >= 1) {
        a.resolve();
        return false;
      }
      return true;
    });
    if (!this.anims.length) this.controls.enabled = true;
  }

  private cancelAnims(): void {
    this.anims.forEach((a) => a.resolve());
    this.anims = [];
    this.controls.enabled = true;
  }

  // ---------------------------------------------------------------- caméra
  getCenterLatLon(): { lat: number; lon: number } {
    return this.mode === "globe" ? dirToLatLon(this.camera.position) : planeToLatLon(this.controls.target);
  }

  getDistance(): number {
    return this.mode === "globe" ? this.camera.position.length() : this.camera.position.distanceTo(this.controls.target);
  }

  getMode(): ViewMode {
    return this.mode;
  }

  isSatellite(): boolean {
    return this.satellite;
  }

  isRotating(): boolean {
    return this.controls.autoRotate;
  }

  saveView(): SavedView {
    return { mode: this.mode, position: this.camera.position.clone(), target: this.controls.target.clone() };
  }

  async restoreView(v: SavedView): Promise<void> {
    if (v.mode !== this.mode) await this.toggleFlat();
    const p0 = this.camera.position.clone();
    const t0 = this.controls.target.clone();
    if (this.mode === "globe") {
      const d0 = p0.length(), d1 = v.position.length();
      const a = p0.clone().normalize(), b = v.position.clone().normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(a, b);
      const id = new THREE.Quaternion();
      await this.animate(1600, (t) => {
        const qt = id.clone().slerp(q, t);
        this.camera.position.copy(a).applyQuaternion(qt).multiplyScalar(THREE.MathUtils.lerp(d0, d1, t));
      });
    } else {
      await this.animate(1400, (t) => {
        this.camera.position.lerpVectors(p0, v.position, t);
        this.controls.target.lerpVectors(t0, v.target, t);
      });
    }
    this.onStateChange();
  }

  /** Vol vers un lieu : trajectoire courbe, 2 s, easing doux. */
  async flyTo(lat: number, lon: number, distance = 200, duration = 2000): Promise<void> {
    this.cancelAnims();
    if (this.mode === "globe") {
      const a = this.camera.position.clone().normalize();
      const b = spherePos(lat, lon, 1);
      const d0 = this.camera.position.length();
      const angle = a.angleTo(b);
      const q = new THREE.Quaternion().setFromUnitVectors(a, b);
      const id = new THREE.Quaternion();
      const bump = (angle / Math.PI) * 140;
      await this.animate(
        duration,
        (t) => {
          const qt = id.clone().slerp(q, t);
          const d = THREE.MathUtils.lerp(d0, distance, t) + bump * Math.sin(Math.PI * t);
          this.camera.position.copy(a).applyQuaternion(qt).multiplyScalar(d);
        },
        easeInOutSine,
      );
    } else {
      const t0 = this.controls.target.clone();
      const t1 = planePos(lat, lon);
      const d0 = this.camera.position.distanceTo(t0);
      const d1 = Math.max(110, distance * 0.7);
      const span = t0.distanceTo(t1);
      await this.animate(
        duration,
        (t) => {
          this.controls.target.lerpVectors(t0, t1, t);
          const d = THREE.MathUtils.lerp(d0, d1, t) + Math.min(200, span * 0.4) * Math.sin(Math.PI * t);
          this.camera.position.set(this.controls.target.x, this.controls.target.y, d);
        },
        easeInOutSine,
      );
    }
    this.onStateChange();
  }

  /** Vue zénithale au-dessus de la zone centrée (aller-retour). */
  async toggleSatellite(): Promise<void> {
    if (this.satellite) {
      this.satellite = false;
      const saved = this.satelliteSaved;
      this.satelliteSaved = null;
      this.onStateChange();
      if (saved) await this.restoreView(saved);
      return;
    }
    this.satelliteSaved = this.saveView();
    this.satellite = true;
    this.onStateChange();
    const { lat, lon } = this.getCenterLatLon();
    await this.flyTo(lat, lon, this.mode === "globe" ? R * 1.45 : 150, 1500);
  }

  /** Morphing globe ↔ carte plane, 1,5 s. */
  async toggleFlat(): Promise<void> {
    this.cancelAnims();
    if (this.satellite) {
      this.satellite = false;
      this.satelliteSaved = null;
    }
    const { lat, lon } = this.getCenterLatLon();
    const p0 = this.camera.position.clone();
    const t0 = this.controls.target.clone();
    const m0 = shared.uMorph.value;
    if (this.mode === "globe") {
      this.mode = "flat";
      const t1 = planePos(THREE.MathUtils.clamp(lat, -50, 50), lon);
      const d = THREE.MathUtils.clamp(p0.length() * 1.1, 220, 520);
      const p1 = new THREE.Vector3(t1.x, t1.y, d);
      this.onStateChange();
      await this.animate(1500, (t) => {
        shared.uMorph.value = THREE.MathUtils.lerp(m0, 1, t);
        this.controls.target.lerpVectors(t0, t1, t);
        this.camera.position.lerpVectors(p0, p1, t);
      });
      this.controls.enableRotate = false;
      this.controls.enablePan = true;
      this.controls.screenSpacePanning = true;
      this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      this.controls.touches.ONE = THREE.TOUCH.PAN;
      this.controls.minDistance = 60;
      this.controls.maxDistance = 900;
    } else {
      this.mode = "globe";
      const d = THREE.MathUtils.clamp(p0.distanceTo(t0), MIN_DIST + 40, fitDistance(this.camera.aspect));
      const p1 = spherePos(lat, lon, d);
      this.onStateChange();
      this.controls.enableRotate = true;
      this.controls.enablePan = false;
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.controls.touches.ONE = THREE.TOUCH.ROTATE;
      this.controls.minDistance = MIN_DIST;
      this.controls.maxDistance = MAX_DIST;
      const origin = new THREE.Vector3();
      await this.animate(1500, (t) => {
        shared.uMorph.value = THREE.MathUtils.lerp(m0, 0, t);
        this.controls.target.lerpVectors(t0, origin, t);
        this.camera.position.lerpVectors(p0, p1, t);
      });
    }
    this.onStateChange();
  }

  private clampFlatTarget(): void {
    const t = this.controls.target;
    const cx = THREE.MathUtils.clamp(t.x, -MAP_HALF_W, MAP_HALF_W);
    const cy = THREE.MathUtils.clamp(t.y, -MAP_HALF_H, MAP_HALF_H);
    if (cx !== t.x || cy !== t.y) {
      this.camera.position.x += cx - t.x;
      this.camera.position.y += cy - t.y;
      t.set(cx, cy, 0);
    }
  }

  /** Rotation au clavier (flèches). */
  nudge(dx: number, dy: number): void {
    this.lastInteraction = performance.now();
    if (this.mode === "globe") {
      const p = this.camera.position;
      p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -dx * 0.12);
      const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), p).normalize();
      const next = p.clone().applyAxisAngle(right, dy * 0.1);
      if (Math.abs(next.clone().normalize().y) < 0.97) p.copy(next);
    } else {
      const step = this.getDistance() * 0.12;
      this.controls.target.x += dx * step;
      this.controls.target.y += dy * step;
      this.camera.position.x += dx * step;
      this.camera.position.y += dy * step;
    }
  }

  // ---------------------------------------------------------------- réglages
  toggleRotation(): boolean {
    this.rotationPaused = !this.rotationPaused;
    if (!this.rotationPaused) this.lastInteraction = -Infinity;
    this.onStateChange();
    return !this.rotationPaused;
  }

  isRotationPaused(): boolean {
    return this.rotationPaused;
  }

  setPanelOpen(open: boolean): void {
    this.panelOpen = open;
    // La fiche cache une partie de l'écran : on recentre la scène sur la zone libre.
    // Grand écran : panneau de ~444 px à droite. Mobile : feuille de 72 % de hauteur en bas.
    if (!open) this.setViewShift(0, 0);
    else if (window.innerWidth > 768) this.setViewShift(Math.min(222, window.innerWidth * 0.25), 0);
    else this.setViewShift(0, window.innerHeight * 0.33);
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
    shared.uFlicker.value = on ? 0 : 1;
    this.markers.setPulse(!on);
    this.holoPass.uniforms.uScan!.value = on ? 0.4 : 1;
    this.orbitMats.forEach((m) => (m.uniforms.uSpeed!.value = on ? 0 : 1));
  }
}
