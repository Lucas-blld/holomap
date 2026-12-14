import * as THREE from "three";
import { MAP_HALF_W } from "./geo";

/**
 * Uniforms partagés par tous les matériaux du globe : un seul objet,
 * mis à jour une fois par image.
 */
export const shared = {
  uTime: { value: 0 },
  uMorph: { value: 0 },
  uGlitch: { value: 0 },
  uGlitchY: { value: 9999 },
  uFlicker: { value: 1 },
  uPixelRatio: { value: 1 },
};

/**
 * Avancement du morphing pour un point d'abscisse plane x : le centre de la carte
 * se déroule avant les bords. Doit rester identique à la version GLSL ci-dessous.
 */
export function morphAt(global: number, planeX: number): number {
  const m = THREE.MathUtils.clamp(global * 1.5 - (Math.abs(planeX) / MAP_HALF_W) * 0.5, 0, 1);
  return m * m * (3 - 2 * m);
}

export const MORPH_GLSL = /* glsl */ `
uniform float uMorph;
uniform float uTime;
uniform float uGlitch;
uniform float uGlitchY;
attribute vec3 aPlane;
float morphFactor() {
  float m = clamp(uMorph * 1.5 - abs(aPlane.x) / ${MAP_HALF_W.toFixed(4)} * 0.5, 0.0, 1.0);
  return m * m * (3.0 - 2.0 * m);
}
vec3 morphPos(vec3 sphere) {
  vec3 p = mix(sphere, aPlane, morphFactor());
  float band = 1.0 - smoothstep(0.0, 5.0, abs(p.y - uGlitchY));
  p.x += band * uGlitch * 5.0;
  return p;
}
vec3 morphNormal(vec3 sphere) {
  return normalize(mix(normalize(sphere), vec3(0.0, 0.0, 1.0), morphFactor()));
}
`;

const SCAN_GLSL = /* glsl */ `
float holoScan(vec3 wp) {
  float sweep = smoothstep(0.92, 1.0, fract(wp.y * 0.015 - uTime * 0.05));
  float fine = 0.88 + 0.12 * sin(wp.y * 1.7 + uTime * 0.6);
  return fine + sweep * 0.9;
}
`;

/** Points des terres émergées. */
export function landPointsMaterial(color: THREE.Color, size: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: color }, uSize: { value: size } },
    vertexShader: /* glsl */ `
      ${MORPH_GLSL}
      attribute float aRand;
      uniform float uSize;
      uniform float uPixelRatio;
      uniform float uFlicker;
      varying float vFacing;
      varying float vTw;
      varying vec3 vWorld;
      void main() {
        vec3 p = morphPos(position);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 n = normalize(normalMatrix * morphNormal(position));
        vFacing = dot(n, normalize(-mv.xyz));
        vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
        vTw = 1.0 - uFlicker * 0.45 * (0.5 + 0.5 * sin(uTime * 2.1 + aRand * 90.0)) * step(0.82, fract(aRand * 13.7));
        gl_PointSize = uSize * uPixelRatio * (260.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      varying float vFacing;
      varying float vTw;
      varying vec3 vWorld;
      ${SCAN_GLSL}
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float soft = smoothstep(0.5, 0.1, d);
        float front = smoothstep(-0.15, 0.3, vFacing);
        float rim = pow(1.0 - clamp(vFacing, 0.0, 1.0), 2.2);
        float a = mix(0.10, 0.95, front) * soft * vTw * holoScan(vWorld);
        vec3 col = uColor * (0.75 + rim * 1.1);
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Lignes morphables (frontières, grille). */
export function holoLineMaterial(color: THREE.Color, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: color }, uOpacity: { value: opacity } },
    vertexShader: /* glsl */ `
      ${MORPH_GLSL}
      varying float vFacing;
      varying vec3 vWorld;
      void main() {
        vec3 p = morphPos(position);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 n = normalize(normalMatrix * morphNormal(position));
        vFacing = dot(n, normalize(-mv.xyz));
        vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying float vFacing;
      varying vec3 vWorld;
      ${SCAN_GLSL}
      void main() {
        float front = smoothstep(-0.1, 0.25, vFacing);
        float a = uOpacity * mix(0.08, 1.0, front) * holoScan(vWorld);
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Sphère intérieure : fond sombre + bord de Fresnel. Devient le fond de la carte en vue plane. */
export function coreMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uDeep: { value: new THREE.Color("#020a18") }, uRim: { value: new THREE.Color("#00e5ff") } },
    vertexShader: /* glsl */ `
      ${MORPH_GLSL}
      varying float vFacing;
      varying vec3 vWorld;
      varying float vMorph;
      void main() {
        vec3 p = morphPos(position);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 n = normalize(normalMatrix * morphNormal(position));
        vFacing = dot(n, normalize(-mv.xyz));
        vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
        vMorph = morphFactor();
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uDeep;
      uniform vec3 uRim;
      uniform float uTime;
      varying float vFacing;
      varying vec3 vWorld;
      varying float vMorph;
      ${SCAN_GLSL}
      void main() {
        float f = pow(1.0 - clamp(abs(vFacing), 0.0, 1.0), 4.0);
        vec3 col = uDeep + uRim * f * 0.22 * (1.0 - vMorph);
        col *= holoScan(vWorld);
        float a = mix(0.9, 0.8, vMorph);
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
}

/** Halo atmosphérique (sphère plus grande, face arrière). */
export function atmosphereMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color("#00b8ff") }, uFade: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uFade;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float i = pow(clamp(0.62 + dot(vN, vV), 0.0, 1.0), 6.0);
        gl_FragColor = vec4(uColor, i * 0.45 * uFade);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Anneaux orbitaux en tirets qui défilent. */
export function orbitMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uColor: { value: color }, uFade: { value: 1 }, uSpeed: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute float aT;
      varying float vT;
      void main() {
        vT = aT;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uFade;
      uniform float uSpeed;
      varying float vT;
      void main() {
        float dash = step(0.45, fract(vT * 160.0 - uTime * 0.6 * uSpeed));
        float comet = pow(fract(vT - uTime * 0.03 * uSpeed), 6.0);
        float a = (0.12 + dash * 0.18 + comet * 0.9) * uFade;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Points lumineux des marqueurs. */
export function markerDotMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: /* glsl */ `
      ${MORPH_GLSL}
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFacing;
      void main() {
        vec3 p = morphPos(position);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 n = normalize(normalMatrix * morphNormal(position));
        vFacing = dot(n, normalize(-mv.xyz));
        vColor = aColor;
        vAlpha = aAlpha;
        gl_PointSize = aSize * uPixelRatio * (300.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFacing;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float core = smoothstep(0.32, 0.18, d);
        float glow = smoothstep(0.5, 0.25, d) * 0.18;
        float front = smoothstep(-0.05, 0.2, vFacing);
        float a = (core * 0.85 + glow) * vAlpha * mix(0.06, 1.0, front);
        gl_FragColor = vec4(mix(vColor, vec3(1.0), core * 0.25), a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Anneaux pulsants (instanciés). */
export function ringMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uPulse: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aAlpha;
      attribute float aPhase;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vPhase;
      void main() {
        vUv = uv;
        vColor = aColor;
        vAlpha = aAlpha;
        vPhase = aPhase;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uPulse;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vPhase;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        if (r > 1.0) discard;
        float t = mix(0.55, fract(uTime * 0.45 + vPhase), uPulse);
        float wave = smoothstep(0.07, 0.0, abs(r - t)) * (1.0 - t);
        float t2 = mix(0.85, fract(uTime * 0.45 + vPhase + 0.5), uPulse);
        float wave2 = smoothstep(0.05, 0.0, abs(r - t2)) * (1.0 - t2) * 0.6;
        float base = smoothstep(0.04, 0.0, abs(r - 0.3)) * 0.5;
        gl_FragColor = vec4(vColor, (wave + wave2 + base) * vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** Faisceaux verticaux (instanciés). */
export function beamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aAlpha;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vUv = uv;
        vColor = aColor;
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        // clamp : pow() d'une valeur négative donne NaN, que le bloom étale sur tout l'écran.
        float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.6);
        float pulse = smoothstep(0.08, 0.0, abs(fract(vUv.y - uTime * 0.5) - 0.5)) * 0.6;
        gl_FragColor = vec4(vColor, (fade * 0.75 + pulse * fade) * vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** Passe finale : scanlines d'écran, aberration chromatique, glitch, vignette. */
export const HoloPassShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uGlitch: { value: 0 },
    uScan: { value: 1 },
    uRes: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uGlitch;
    uniform float uScan;
    uniform vec2 uRes;
    varying vec2 vUv;
    float hash(float n) { return fract(sin(n) * 43758.5453); }
    void main() {
      vec2 uv = vUv;
      float row = floor(uv.y * 48.0);
      float tear = step(0.9, hash(row + floor(uTime * 24.0))) * uGlitch;
      uv.x += (hash(row * 3.1 + uTime) - 0.5) * 0.04 * tear;
      float off = 0.0009 + uGlitch * 0.004;
      float r = texture2D(tDiffuse, uv + vec2(off, 0.0)).r;
      vec4 g = texture2D(tDiffuse, uv);
      float b = texture2D(tDiffuse, uv - vec2(off, 0.0)).b;
      vec3 col = vec3(r, g.g, b);
      float scan = mix(1.0, 0.9 + 0.1 * sin(uv.y * uRes.y * 1.4), uScan);
      float vig = smoothstep(1.25, 0.3, length((vUv - 0.5) * vec2(1.1, 1.0)) * 1.4);
      col *= scan * mix(0.55, 1.0, vig);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};
