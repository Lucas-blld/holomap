import * as THREE from "three";
import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { Feature, FeatureCollection, Geometry, MultiLineString, Position } from "geojson";
import landTopo from "world-atlas/land-110m.json";
import countriesTopo from "world-atlas/countries-110m.json";
import { R, planePos, spherePos } from "./geo";

type LandTopology = Topology<{ land: GeometryCollection }>;
type CountriesTopology = Topology<{ countries: GeometryCollection }>;

const MASK_W = 2048;
const MASK_H = 1024;

/** Rasterise les terres émergées (Natural Earth 110m) en masque équirectangulaire. */
function buildLandMask(): (lat: number, lon: number) => boolean {
  const topo = landTopo as unknown as LandTopology;
  const land = feature(topo, topo.objects.land) as FeatureCollection | Feature;
  const canvas = document.createElement("canvas");
  canvas.width = MASK_W;
  canvas.height = MASK_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D indisponible");
  ctx.fillStyle = "#fff";
  const toXY = (p: Position): [number, number] => [((p[0]! + 180) / 360) * MASK_W, ((90 - p[1]!) / 180) * MASK_H];

  const drawGeometry = (g: Geometry): void => {
    const polys: Position[][][] =
      g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      ctx.beginPath();
      for (const ring of poly) {
        ring.forEach((p, i) => {
          const [x, y] = toXY(p);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
      }
      ctx.fill("evenodd");
    }
  };
  const features = land.type === "FeatureCollection" ? land.features : [land];
  for (const f of features) if (f.geometry) drawGeometry(f.geometry);

  const data = ctx.getImageData(0, 0, MASK_W, MASK_H).data;
  return (lat, lon) => {
    const x = Math.min(MASK_W - 1, Math.max(0, Math.floor(((lon + 180) / 360) * MASK_W)));
    const y = Math.min(MASK_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * MASK_H)));
    return (data[(y * MASK_W + x) * 4] ?? 0) > 127;
  };
}

/** Grille de points à espacement quasi constant sur les terres. */
export function buildLandPoints(stepDeg: number): THREE.BufferGeometry {
  const isLand = buildLandMask();
  const sphere: number[] = [];
  const plane: number[] = [];
  const rand: number[] = [];
  const v = new THREE.Vector3();
  for (let lat = -88; lat <= 88; lat += stepDeg) {
    const n = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / stepDeg));
    for (let i = 0; i < n; i++) {
      const lon = -180 + (i + 0.5) * (360 / n);
      if (!isLand(lat, lon)) continue;
      spherePos(lat, lon, R * 1.002, v);
      sphere.push(v.x, v.y, v.z);
      planePos(lat, lon, v, 0.2);
      plane.push(v.x, v.y, v.z);
      rand.push(Math.random());
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(sphere, 3));
  g.setAttribute("aPlane", new THREE.Float32BufferAttribute(plane, 3));
  g.setAttribute("aRand", new THREE.Float32BufferAttribute(rand, 1));
  return g;
}

/** Construit des segments morphables à partir de polylignes lat/lon. */
function segmentsGeometry(lines: Position[][], radius: number, lift: number, maxStepDeg = 2): THREE.BufferGeometry {
  const sphere: number[] = [];
  const plane: number[] = [];
  const a = new THREE.Vector3();
  const push = (lat: number, lon: number): void => {
    spherePos(lat, lon, radius, a);
    sphere.push(a.x, a.y, a.z);
    planePos(lat, lon, a, lift);
    plane.push(a.x, a.y, a.z);
  };
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const p = line[i]!;
      const q = line[i + 1]!;
      const lon1 = p[0]!, lat1 = p[1]!, lon2 = q[0]!, lat2 = q[1]!;
      // Un segment qui traverse l'antiméridien traverserait toute la carte plane : on l'ignore.
      if (Math.abs(lon2 - lon1) > 180) continue;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(lon2 - lon1), Math.abs(lat2 - lat1)) / maxStepDeg));
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps, t1 = (s + 1) / steps;
        push(lat1 + (lat2 - lat1) * t0, lon1 + (lon2 - lon1) * t0);
        push(lat1 + (lat2 - lat1) * t1, lon1 + (lon2 - lon1) * t1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(sphere, 3));
  g.setAttribute("aPlane", new THREE.Float32BufferAttribute(plane, 3));
  return g;
}

/** Frontières entre pays + traits de côte. */
export function buildBorders(): { borders: THREE.BufferGeometry; coasts: THREE.BufferGeometry } {
  const topo = countriesTopo as unknown as CountriesTopology;
  const inner = mesh(topo, topo.objects.countries, (a, b) => a !== b) as MultiLineString;
  const outer = mesh(topo, topo.objects.countries, (a, b) => a === b) as MultiLineString;
  return {
    borders: segmentsGeometry(inner.coordinates, R * 1.003, 0.3),
    coasts: segmentsGeometry(outer.coordinates, R * 1.003, 0.3),
  };
}

/** Grille de latitude/longitude. */
export function buildGraticule(step = 15): THREE.BufferGeometry {
  const lines: Position[][] = [];
  for (let lat = -75; lat <= 75; lat += step) {
    const l: Position[] = [];
    for (let lon = -180; lon <= 180; lon += 3) l.push([lon, lat]);
    lines.push(l);
  }
  for (let lon = -180; lon <= 180; lon += step) {
    const l: Position[] = [];
    for (let lat = -88; lat <= 88; lat += 4) l.push([lon, lat]);
    lines.push(l);
  }
  return segmentsGeometry(lines, R * 1.001, 0.1, 3);
}

/** Sphère pleine construite en grille lat/lon, pour pouvoir la morpher en rectangle. */
export function buildCoreSphere(): THREE.BufferGeometry {
  const rows = 64, cols = 128;
  const sphere: number[] = [];
  const plane: number[] = [];
  const idx: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i <= rows; i++) {
    const lat = 90 - (180 * i) / rows;
    for (let j = 0; j <= cols; j++) {
      const lon = -180 + (360 * j) / cols;
      spherePos(lat, lon, R * 0.995, v);
      sphere.push(v.x, v.y, v.z);
      planePos(lat, lon, v, -0.5);
      plane.push(v.x, v.y, v.z);
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j, b = a + cols + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(sphere, 3));
  g.setAttribute("aPlane", new THREE.Float32BufferAttribute(plane, 3));
  g.setIndex(idx);
  return g;
}

/** Cercle pour les anneaux orbitaux, avec un paramètre aT ∈ [0, 1]. */
export function buildOrbit(radius: number, segments = 360): THREE.BufferGeometry {
  const pos: number[] = [];
  const t: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    t.push(i / segments);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aT", new THREE.Float32BufferAttribute(t, 1));
  return g;
}
