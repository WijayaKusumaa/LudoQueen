/**
 * GpuParticles.tsx
 *
 * Sistem partikel berbasis GPU (perhitungan posisi, gerak curl, gravitasi, dan fade
 * sepenuhnya di vertex/fragment shader tanpa loop CPU per-frame).
 */

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ShaderMaterial,
} from 'three';
import { useCustomization, type ArenaSkinId } from '../customization';
import type { PresentationController } from './presentation';
import { PLAYER_THEME } from '../palette';

interface AmbientTheme {
  readonly color: string;
  readonly size: number;
  readonly speedY: number;
  readonly opacity: number;
}

const AMBIENT_THEMES: Readonly<Record<ArenaSkinId, AmbientTheme>> = {
  classic: { color: '#fff7d6', size: 22, speedY: 0.14, opacity: 0.65 },
  forest: { color: '#d9f99d', size: 26, speedY: 0.16, opacity: 0.8 },
  candy: { color: '#fbcfe8', size: 24, speedY: 0.12, opacity: 0.78 },
  space: { color: '#c4b5fd', size: 24, speedY: 0.04, opacity: 0.85 },
  lava: { color: '#fb923c', size: 28, speedY: 0.55, opacity: 0.9 },
  ice: { color: '#f0f9ff', size: 22, speedY: -0.38, opacity: 0.85 },
};

const ambientVertex = /* glsl */ `
  attribute float aPhase;
  attribute float aScale;
  uniform float uTime;
  uniform float uSpeedY;
  uniform float uSize;
  uniform float uPixelRatio;
  varying float vAlpha;

  void main() {
    vec3 p = position;
    float t = uTime;

    // Gerak melayang & curl ringan di GPU
    p.x += sin(t * 0.55 + aPhase * 6.2831) * 0.55;
    p.z += cos(t * 0.48 + aPhase * 4.7123) * 0.55;

    // Bungkus vertikal halus [0..6]
    float ySpan = 6.0;
    p.y = mod(p.y + t * uSpeedY, ySpan);
    if (p.y < 0.0) p.y += ySpan;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * aScale * uPixelRatio / max(-mv.z, 1.0);

    float edgeFade = smoothstep(0.0, 0.8, p.y) * smoothstep(ySpan, ySpan - 0.9, p.y);
    float twinkle = 0.6 + 0.4 * sin(t * 2.3 + aPhase * 12.56);
    vAlpha = edgeFade * twinkle;
  }
`;

const particleFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    vec2 d = gl_PointCoord - vec2(0.5);
    float r2 = dot(d, d);
    if (r2 > 0.25) discard;
    float soft = exp(-r2 * 14.0);
    gl_FragColor = vec4(uColor, soft * vAlpha * uOpacity);
  }
`;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Medan partikel ambient berbasis GPU untuk suasana tiap arena. */
export function AmbientGpuParticles({ animate }: { animate: boolean }) {
  const { arenaDef } = useCustomization();
  const theme = AMBIENT_THEMES[arenaDef.id];
  const matRef = useRef<ShaderMaterial>(null);

  const geometry = useMemo(() => {
    const count = 320;
    const rand = rng(20261227);
    const pos = new Float32Array(count * 3);
    const phase = new Float32Array(count);
    const scale = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (rand() * 2 - 1) * 15;
      pos[i * 3 + 1] = rand() * 6;
      pos[i * 3 + 2] = (rand() * 2 - 1) * 15;
      phase[i] = rand();
      scale[i] = 0.65 + rand() * 0.9;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aPhase', new BufferAttribute(phase, 1));
    g.setAttribute('aScale', new BufferAttribute(scale, 1));
    return g;
  }, []);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uSpeedY: { value: theme.speedY },
      uSize: { value: theme.size },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uColor: { value: new Color(theme.color) },
      uOpacity: { value: theme.opacity },
    }),
    [],
  );

  useEffect(() => {
    uniforms.uSpeedY.value = theme.speedY;
    uniforms.uSize.value = theme.size;
    uniforms.uColor.value.set(theme.color);
    uniforms.uOpacity.value = theme.opacity;
  }, [theme, uniforms]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame((_, dt) => {
    if (animate && matRef.current) {
      matRef.current.uniforms['uTime']!.value += Math.min(dt, 0.05);
    }
  });

  return (
    <points geometry={geometry} frustumCulled={false} renderOrder={5}>
      <shaderMaterial
        ref={matRef}
        uniforms={uniforms}
        vertexShader={ambientVertex}
        fragmentShader={particleFragment}
        transparent
        depthWrite={false}
        blending={AdditiveBlending}
      />
    </points>
  );
}

// ─── GPU Burst Particles untuk event mendarat / tangkapan / home ──────────────

const BURST_PER_EVENT = 28;
const MAX_BURSTS = 6;
const TOTAL_BURST_PTS = BURST_PER_EVENT * MAX_BURSTS;

const burstVertex = /* glsl */ `
  attribute vec3 aVel;
  attribute vec3 aColor;
  attribute float aBirth;
  attribute float aLife;
  uniform float uNow;
  uniform float uPixelRatio;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float age = (uNow - aBirth) / max(aLife, 0.001);
    if (aBirth < 0.0 || age < 0.0 || age > 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vAlpha = 0.0;
      vColor = aColor;
      return;
    }

    float sec = (uNow - aBirth) * 0.001;
    vec3 p = position + aVel * sec + vec3(0.0, -3.2 * sec * sec, 0.0);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = (26.0 * (1.0 - age * 0.55)) * uPixelRatio / max(-mv.z, 1.0);
    vColor = aColor;
    vAlpha = (1.0 - age) * (1.0 - age);
  }
`;

const burstFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.001) discard;
    vec2 d = gl_PointCoord - vec2(0.5);
    float r2 = dot(d, d);
    if (r2 > 0.25) discard;
    float soft = exp(-r2 * 12.0);
    gl_FragColor = vec4(vColor, soft * vAlpha);
  }
`;

/** Ledakan partikel GPU saat pion mendarat, menangkap lawan, atau mencapai home. */
export function BurstGpuParticles({ presentation }: { presentation: PresentationController }) {
  const matRef = useRef<ShaderMaterial>(null);
  const seenIds = useRef<Set<number>>(new Set());
  const cursor = useRef(0);

  const buffers = useMemo(() => {
    const pos = new Float32Array(TOTAL_BURST_PTS * 3);
    const vel = new Float32Array(TOTAL_BURST_PTS * 3);
    const col = new Float32Array(TOTAL_BURST_PTS * 3);
    const birth = new Float32Array(TOTAL_BURST_PTS).fill(-1);
    const life = new Float32Array(TOTAL_BURST_PTS).fill(500);

    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aVel', new BufferAttribute(vel, 3));
    g.setAttribute('aColor', new BufferAttribute(col, 3));
    g.setAttribute('aBirth', new BufferAttribute(birth, 1));
    g.setAttribute('aLife', new BufferAttribute(life, 1));
    return { g, pos, vel, col, birth, life };
  }, []);

  const uniforms = useMemo(
    () => ({
      uNow: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
    }),
    [],
  );

  useEffect(() => () => buffers.g.dispose(), [buffers]);

  useFrame(() => {
    const now = presentation.time;
    uniforms.uNow.value = now;

    const effects = presentation.activeEffects;
    let dirty = false;
    for (const fx of effects) {
      if (seenIds.current.has(fx.id)) continue;
      seenIds.current.add(fx.id);
      if (seenIds.current.size > 64) {
        const first = seenIds.current.values().next().value;
        if (first !== undefined) seenIds.current.delete(first);
      }

      const slot = cursor.current % MAX_BURSTS;
      cursor.current += 1;
      const base = slot * BURST_PER_EVENT;
      const c = new Color(PLAYER_THEME[fx.color].light);
      const speedScale = fx.kind === 'home' ? 2.8 : fx.kind === 'capture' ? 2.4 : 1.5;
      const lifeMs = fx.kind === 'home' ? 750 : fx.kind === 'capture' ? 600 : 450;

      for (let i = 0; i < BURST_PER_EVENT; i++) {
        const idx = base + i;
        const angle = (i / BURST_PER_EVENT) * Math.PI * 2 + (i % 3) * 0.2;
        const rSpd = (0.45 + ((i * 37) % 10) / 14) * speedScale;
        buffers.pos[idx * 3] = fx.pos[0];
        buffers.pos[idx * 3 + 1] = fx.pos[1] + 0.12;
        buffers.pos[idx * 3 + 2] = fx.pos[2];

        buffers.vel[idx * 3] = Math.cos(angle) * rSpd;
        buffers.vel[idx * 3 + 1] = (0.9 + ((i * 19) % 10) / 10) * speedScale * 0.75;
        buffers.vel[idx * 3 + 2] = Math.sin(angle) * rSpd;

        buffers.col[idx * 3] = c.r;
        buffers.col[idx * 3 + 1] = c.g;
        buffers.col[idx * 3 + 2] = c.b;

        buffers.birth[idx] = fx.born;
        buffers.life[idx] = lifeMs;
      }
      dirty = true;
    }

    if (dirty) {
      buffers.g.getAttribute('position').needsUpdate = true;
      buffers.g.getAttribute('aVel').needsUpdate = true;
      buffers.g.getAttribute('aColor').needsUpdate = true;
      buffers.g.getAttribute('aBirth').needsUpdate = true;
      buffers.g.getAttribute('aLife').needsUpdate = true;
    }
  });

  return (
    <points geometry={buffers.g} frustumCulled={false} renderOrder={6}>
      <shaderMaterial
        ref={matRef}
        uniforms={uniforms}
        vertexShader={burstVertex}
        fragmentShader={burstFragment}
        transparent
        depthWrite={false}
        blending={AdditiveBlending}
      />
    </points>
  );
}
