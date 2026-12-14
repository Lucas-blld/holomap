import * as THREE from "three";

/** Rayon du globe en unités de scène. */
export const R = 100;
const DEG = Math.PI / 180;

/**
 * Position sur la sphère. Longitude 0 face à +Z, nord vers +Y.
 */
export function spherePos(lat: number, lon: number, radius = R, out = new THREE.Vector3()): THREE.Vector3 {
  const phi = lat * DEG;
  const lam = lon * DEG;
  return out.set(radius * Math.cos(phi) * Math.sin(lam), radius * Math.sin(phi), radius * Math.cos(phi) * Math.cos(lam));
}

/**
 * Position sur la carte plane (projection équirectangulaire), dans le plan z = 0.
 * Largeur 2πR, hauteur πR : même échelle qu'à l'équateur du globe.
 */
export function planePos(lat: number, lon: number, out = new THREE.Vector3(), lift = 0): THREE.Vector3 {
  return out.set(R * lon * DEG, R * lat * DEG, lift);
}

/** Latitude / longitude d'une direction (vecteur non nul). */
export function dirToLatLon(dir: THREE.Vector3): { lat: number; lon: number } {
  const n = dir.clone().normalize();
  const lat = Math.asin(THREE.MathUtils.clamp(n.y, -1, 1)) / DEG;
  const lon = Math.atan2(n.x, n.z) / DEG;
  return { lat, lon };
}

/** Latitude / longitude d'un point de la carte plane. */
export function planeToLatLon(p: THREE.Vector3): { lat: number; lon: number } {
  return {
    lat: THREE.MathUtils.clamp(p.y / (R * DEG), -90, 90),
    lon: THREE.MathUtils.clamp(p.x / (R * DEG), -180, 180),
  };
}

export const MAP_HALF_W = R * Math.PI;
export const MAP_HALF_H = (R * Math.PI) / 2;
