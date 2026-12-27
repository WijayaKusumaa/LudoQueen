/**
 * ArenaScenery.tsx
 *
 * Medan PBR + dekorasi 3D realistis (smooth high-segment + organic displacement + PBR maps)
 * untuk tiap Arena (forest, candy, space, lava, ice).
 * Hanya visual: tidak menyentuh papan, jalur, maupun logika permainan.
 */

import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  LatheGeometry,
  Material,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  RingGeometry,
  SRGBColorSpace,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useCustomization, type ArenaSkinId } from '../customization';
import {
  clamp01,
  deform,
  fbm3,
  heightToNormal,
  makePBRMaps,
  noise3,
  normalFromCanvas,
  organicNoise,
  paintVertices,
  ridged3,
  rng,
  smoothstep,
} from './organic';

/** Tinggi permukaan medan tematik (sedikit di atas laut -0.55). */
const GROUND_Y = -0.5;

type Prop = readonly [x: number, z: number, s: number, r: number];

/** Titik tersebar di luar papan (Chebyshev >= 8.8), saling berjarak. */
function scatter(n: number, seed: number, rMax = 14.5, minGap2 = 3.6): Prop[] {
  const rand = rng(seed);
  const out: Prop[] = [];
  let guard = 0;
  while (out.length < n && guard++ < 1500) {
    const x = (rand() * 2 - 1) * rMax;
    const z = (rand() * 2 - 1) * rMax;
    if (Math.max(Math.abs(x), Math.abs(z)) < 8.8) continue;
    if (out.some(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 < minGap2)) continue;
    out.push([x, z, 0.85 + rand() * 0.75, rand() * Math.PI * 2]);
  }
  return out;
}

// ─── Tekstur medan PBR prosedural ─────────────────────────────────────────────

const SZ = 1024;
type Ctx = CanvasRenderingContext2D;

function canvas(): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas');
  c.width = c.height = SZ;
  return [c, c.getContext('2d')!];
}

/** Gambar elemen pada 9 offset agar tekstur tileable tanpa sambungan. */
function wrap(x: number, y: number, fn: (x: number, y: number) => void) {
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) fn(x + dx * SZ, y + dy * SZ);
}

function blobs(ctx: Ctx, rand: () => number, n: number, rMin: number, rMax: number, colors: string[], alpha: number) {
  for (let i = 0; i < n; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const r = rMin + rand() * (rMax - rMin);
    const col = colors[Math.floor(rand() * colors.length)]!;
    wrap(x, y, (px, py) => {
      const g = ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.globalAlpha = 1;
}

function crackPaths(rand: () => number, n: number): [number, number][][] {
  const paths: [number, number][][] = [];
  const walk = (x: number, y: number, a: number, segs: number, depth: number) => {
    const pts: [number, number][] = [[x, y]];
    for (let i = 0; i < segs; i++) {
      a += (rand() - 0.5) * 1.3;
      const l = 18 + rand() * 30;
      x += Math.cos(a) * l;
      y += Math.sin(a) * l;
      pts.push([x, y]);
      if (depth < 2 && rand() < 0.16) walk(x, y, a + (rand() < 0.5 ? 1 : -1) * (0.6 + rand() * 0.6), 4 + Math.floor(rand() * 5), depth + 1);
    }
    paths.push(pts);
  };
  for (let i = 0; i < n; i++) walk(rand() * SZ, rand() * SZ, rand() * Math.PI * 2, 9 + Math.floor(rand() * 8), 0);
  return paths;
}

function strokePaths(ctx: Ctx, paths: [number, number][][], color: string, width: number, glow = 0, glowColor = color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowBlur = glow;
  ctx.shadowColor = glowColor;
  for (const p of paths) {
    wrap(0, 0, (ox, oy) => {
      ctx.beginPath();
      p.forEach(([x, y], i) => (i ? ctx.lineTo(x + ox, y + oy) : ctx.moveTo(x + ox, y + oy)));
      ctx.stroke();
    });
  }
  ctx.shadowBlur = 0;
}

interface Terrain {
  map: CanvasTexture;
  normalMap: Texture;
  roughnessMap?: Texture;
  emissive?: CanvasTexture;
  roughness: number;
  metalness: number;
  clearcoat?: number;
}

function tex(c: HTMLCanvasElement, srgb = true): CanvasTexture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(5, 5);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

function paintForest(): Terrain {
  const rand = rng(101);
  const [c, ctx] = canvas();
  // Palet natural earth-tone hutan (lumut, tanah lembap, rumput desaturated)
  ctx.fillStyle = '#334d29';
  ctx.fillRect(0, 0, SZ, SZ);
  blobs(ctx, rand, 85, 55, 160, ['#263d1f', '#3f5a2e', '#4c462e', '#2a4124', '#556b38'], 0.36);
  const greens = ['#263c1e', '#385229', '#4a6434', '#5d7340', '#3f3827'];
  for (let i = 0; i < 6500; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const a = -Math.PI / 2 + (rand() - 0.5) * 1.1;
    const l = 5 + rand() * 9;
    ctx.strokeStyle = greens[Math.floor(rand() * greens.length)]!;
    ctx.lineWidth = 1.4;
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
      ctx.stroke();
    });
  }
  // Daun gugur & bunga liar kecil yang natural
  const wild = ['#d6c7a1', '#b59c6b', '#8d5b34', '#e8d8b0'];
  for (let i = 0; i < 140; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const col = wild[Math.floor(rand() * wild.length)]!;
    wrap(x, y, (px, py) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, 1.8 + rand() * 1.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  const pbr = makePBRMaps(101, { cells: 10, strength: 3.2, roughBase: 0.9, roughVar: 0.08, repeat: 5 });
  return { map: tex(c), normalMap: normalFromCanvas(c, 2.4, 5), roughnessMap: pbr.roughnessMap, roughness: 0.94, metalness: 0 };
}

function paintCandy(): Terrain {
  const rand = rng(202);
  const [c, ctx] = canvas();
  ctx.fillStyle = '#e8a2c0';
  ctx.fillRect(0, 0, SZ, SZ);
  blobs(ctx, rand, 65, 65, 180, ['#f5d0e1', '#df8cb0', '#f9e4ee', '#d89cc9'], 0.35);
  ctx.strokeStyle = 'rgba(255,250,252,0.5)';
  ctx.lineWidth = 9;
  for (let i = 0; i < 24; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const r = 30 + rand() * 90;
    const a0 = rand() * 6;
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.arc(px, py, r, a0, a0 + 2.2 + rand());
      ctx.stroke();
    });
  }
  const cols = ['#d9344a', '#e8b030', '#3898d8', '#9868d8', '#34a878', '#fff8f4', '#e88038'];
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  for (let i = 0; i < 700; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const a = rand() * Math.PI;
    const l = 6 + rand() * 5;
    ctx.strokeStyle = cols[Math.floor(rand() * cols.length)]!;
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
      ctx.stroke();
    });
  }
  const pbr = makePBRMaps(202, { cells: 16, strength: 1.4, roughBase: 0.34, roughVar: 0.14, repeat: 5 });
  return { map: tex(c), normalMap: normalFromCanvas(c, 1.8, 5), roughnessMap: pbr.roughnessMap, roughness: 0.36, metalness: 0.02, clearcoat: 0.75 };
}

function paintSpace(): Terrain {
  const rand = rng(303);
  const [c, ctx] = canvas();
  ctx.fillStyle = '#040414';
  ctx.fillRect(0, 0, SZ, SZ);
  blobs(ctx, rand, 18, 160, 340, ['#5b21b6', '#1d4ed8', '#9d174d', '#0369a1'], 0.24);
  blobs(ctx, rand, 24, 60, 160, ['#3b0764', '#1e3a8a', '#701a75'], 0.28);
  const cols = ['#ffffff', '#bfdbfe', '#fde68a', '#fbcfe8'];
  for (let i = 0; i < 1500; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const r = 0.5 + rand() * rand() * 1.8;
    ctx.fillStyle = cols[Math.floor(rand() * cols.length)]!;
    ctx.globalAlpha = 0.5 + rand() * 0.5;
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.globalAlpha = 1;
  for (let i = 0; i < 55; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    ctx.shadowBlur = 9;
    ctx.shadowColor = '#c4b5fd';
    ctx.fillStyle = '#ffffff';
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.arc(px, py, 1.8 + rand() * 1.2, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.shadowBlur = 0;
  const pbr = makePBRMaps(303, { cells: 8, strength: 0.5, roughBase: 0.92, roughVar: 0.04, repeat: 5 });
  return { map: tex(c), normalMap: pbr.normalMap, roughness: 0.95, metalness: 0 };
}

function paintLava(): Terrain {
  const rand = rng(404);
  const [c, ctx] = canvas();
  const [ce, ectx] = canvas();
  ctx.fillStyle = '#181412';
  ctx.fillRect(0, 0, SZ, SZ);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, SZ, SZ);
  blobs(ctx, rand, 85, 45, 140, ['#29221e', '#0d0a09', '#352b26'], 0.44);
  for (let i = 0; i < 2400; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    ctx.fillStyle = rand() < 0.5 ? '#0a0807' : '#3d312b';
    wrap(x, y, (px, py) => ctx.fillRect(px, py, 2 + rand() * 3, 2 + rand() * 3));
  }
  for (let i = 0; i < 7; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    const r = 28 + rand() * 40;
    wrap(x, y, (px, py) => {
      ctx.fillStyle = '#6c240e';
      ctx.beginPath();
      ctx.ellipse(px, py, r * 1.2, r, 0, 0, Math.PI * 2);
      ctx.fill();
      const g = ectx.createRadialGradient(px, py, 0, px, py, r * 1.25);
      g.addColorStop(0, '#fef08a');
      g.addColorStop(0.45, '#f97316');
      g.addColorStop(1, '#7f1d1d');
      ectx.fillStyle = g;
      ectx.beginPath();
      ectx.ellipse(px, py, r * 1.2, r, 0, 0, Math.PI * 2);
      ectx.fill();
    });
  }
  const paths = crackPaths(rand, 13);
  strokePaths(ctx, paths, '#6c240e', 5);
  strokePaths(ectx, paths, '#ea580c', 4.5, 12, '#dc2626');
  strokePaths(ectx, paths, '#fde047', 1.6);
  const pbr = makePBRMaps(404, { cells: 8, ridged: true, strength: 4.2, roughBase: 0.9, roughVar: 0.08, repeat: 5 });
  return {
    map: tex(c),
    normalMap: normalFromCanvas(c, 3.6, 5),
    roughnessMap: pbr.roughnessMap,
    emissive: tex(ce),
    roughness: 0.95,
    metalness: 0.05,
  };
}

function paintIce(): Terrain {
  const rand = rng(505);
  const [c, ctx] = canvas();
  ctx.fillStyle = '#b4daee';
  ctx.fillRect(0, 0, SZ, SZ);
  blobs(ctx, rand, 75, 70, 200, ['#d9effa', '#8fc5e2', '#eef7fc', '#73b3d6'], 0.34);
  const paths = crackPaths(rand, 32);
  strokePaths(ctx, paths, 'rgba(84,148,188,0.85)', 3.0);
  strokePaths(ctx, paths, 'rgba(255,255,255,0.85)', 1.2);
  for (let i = 0; i < 1600; i++) {
    const x = rand() * SZ;
    const y = rand() * SZ;
    ctx.fillStyle = `rgba(255,255,255,${0.25 + rand() * 0.45})`;
    wrap(x, y, (px, py) => {
      ctx.beginPath();
      ctx.arc(px, py, 0.8 + rand() * 1.6, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  const pbr = makePBRMaps(505, { cells: 10, ridged: true, strength: 1.8, roughBase: 0.16, roughVar: 0.1, repeat: 5 });
  return {
    map: tex(c),
    normalMap: normalFromCanvas(c, 2.0, 5),
    roughnessMap: pbr.roughnessMap,
    roughness: 0.16,
    metalness: 0.06,
    clearcoat: 0.95,
  };
}

const _terrain = new Map<ArenaSkinId, Terrain>();
function getTerrain(id: ArenaSkinId): Terrain | null {
  let t = _terrain.get(id);
  if (!t) {
    const make = { forest: paintForest, candy: paintCandy, space: paintSpace, lava: paintLava, ice: paintIce }[id as string] as
      | (() => Terrain)
      | undefined;
    if (!make) return null;
    t = make();
    _terrain.set(id, t);
  }
  return t;
}

function TerrainPlane({ id, animate }: { id: ArenaSkinId; animate: boolean }) {
  const t = useMemo(() => getTerrain(id), [id]);
  const matRef = useRef<MeshPhysicalMaterial>(null);
  useFrame(({ clock }) => {
    if (animate && t?.emissive && matRef.current) {
      matRef.current.emissiveIntensity = 1.25 + Math.sin(clock.getElapsedTime() * 1.6) * 0.3;
    }
  });
  if (!t) return null;
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, GROUND_Y, 0]} receiveShadow>
      <planeGeometry args={[140, 140]} />
      <meshPhysicalMaterial
        ref={matRef}
        map={t.map}
        normalMap={t.normalMap}
        normalScale={new Vector2(0.8, 0.8)}
        roughness={t.roughness}
        metalness={t.metalness}
        clearcoat={t.clearcoat ?? 0}
        clearcoatRoughness={0.08}
        {...(t.roughnessMap ? { roughnessMap: t.roughnessMap } : {})}
        {...(t.emissive ? { emissiveMap: t.emissive, emissive: '#ffffff', emissiveIntensity: 1.25 } : {})}
      />
    </mesh>
  );
}

// ─── Utilitas dekorasi ────────────────────────────────────────────────────────

function Spot({ p, children }: { p: Prop; children: React.ReactNode }) {
  return (
    <group position={[p[0], GROUND_Y, p[1]]} rotation={[0, p[3], 0]} scale={p[2]}>
      {children}
    </group>
  );
}

const _geo = new Map<string, BufferGeometry>();
function geo(key: string, make: () => BufferGeometry): BufferGeometry {
  let g = _geo.get(key);
  if (!g) {
    g = make();
    _geo.set(key, g);
  }
  return g;
}

const _mat = new Map<string, Material>();
function mat<T extends Material>(key: string, make: () => T): T {
  let m = _mat.get(key) as T | undefined;
  if (!m) {
    m = make();
    _mat.set(key, m);
  }
  return m;
}

function merge(list: BufferGeometry[]): BufferGeometry {
  const m = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  if (!m) throw new Error('mergeGeometries gagal');
  return m;
}

const _tc = new Color();
const tint = (hex: string) => _tc.set(hex);

// ─── Material PBR (albedo dari vertex color, detail dari normal/roughness map) ─

const barkMat = () =>
  mat('bark', () => {
    const m = makePBRMaps(11, { cells: 4, stretchY: 6, strength: 4, roughBase: 0.92, roughVar: 0.06, repeat: 2 });
    return new MeshStandardMaterial({ vertexColors: true, roughness: 1, normalMap: m.normalMap, roughnessMap: m.roughnessMap, normalScale: new Vector2(1.2, 1.2) });
  });

const leafMat = () =>
  mat('leaf', () => {
    const m = makePBRMaps(23, { cells: 16, strength: 3, roughBase: 0.8, roughVar: 0.12, repeat: 3 });
    return new MeshStandardMaterial({ vertexColors: true, roughness: 1, normalMap: m.normalMap, roughnessMap: m.roughnessMap, normalScale: new Vector2(0.9, 0.9) });
  });

const grassMat = () =>
  mat('grass', () => new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: DoubleSide }));

const rockMat = () =>
  mat('rock', () => {
    const m = makePBRMaps(37, { cells: 6, ridged: true, strength: 4.5, roughBase: 0.86, roughVar: 0.1, repeat: 2 });
    return new MeshStandardMaterial({ vertexColors: true, roughness: 1, normalMap: m.normalMap, roughnessMap: m.roughnessMap });
  });

const snowMat = () =>
  mat('snow', () => {
    const m = makePBRMaps(53, { cells: 12, strength: 1.4, roughBase: 0.7, roughVar: 0.15, repeat: 3 });
    return new MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 1,
      roughnessMap: m.roughnessMap,
      normalMap: m.normalMap,
      normalScale: new Vector2(0.6, 0.6),
      sheen: 0.6,
      sheenColor: new Color('#e6f6ff'),
      sheenRoughness: 0.5,
    });
  });

const iceMat = () =>
  mat('ice', () => {
    const m = makePBRMaps(61, { cells: 5, ridged: true, strength: 1.6 });
    return new MeshPhysicalMaterial({
      color: '#d6f1fb',
      roughness: 0.07,
      metalness: 0,
      transmission: 0.92,
      thickness: 0.8,
      ior: 1.31,
      attenuationColor: new Color('#4fa6d1'),
      attenuationDistance: 1.1,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      normalMap: m.normalMap,
      normalScale: new Vector2(0.35, 0.35),
    });
  });

const waterMat = () =>
  mat('pondWater', () =>
    new MeshPhysicalMaterial({ color: '#1f3f45', roughness: 0.03, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.02, ior: 1.33, normalMap: makePBRMaps(83, { cells: 6, strength: 0.8 }).normalMap, normalScale: new Vector2(0.15, 0.15) }),
  );

const lavaMat = () =>
  mat('lava', () => new MeshStandardMaterial({ color: '#1a0602', emissive: '#ff4d0f', emissiveIntensity: 3.4, roughness: 0.55 }));

const crystalMat = (hex: string) =>
  mat(`crystal${hex}`, () =>
    new MeshPhysicalMaterial({ color: hex, emissive: hex, emissiveIntensity: 1.8, roughness: 0.08, transmission: 0.5, thickness: 0.4, clearcoat: 1 }),
  );

const candyMat = (hex: string, rough = 0.22) =>
  mat(`candy${hex}${rough}`, () => {
    const m = makePBRMaps(71, { cells: 24, strength: 0.9, repeat: 2 });
    return new MeshPhysicalMaterial({ color: hex, roughness: rough, clearcoat: 1, clearcoatRoughness: 0.08, normalMap: m.normalMap, normalScale: new Vector2(0.18, 0.18) });
  });

const sugarMat = (hex: string) =>
  mat(`sugar${hex}`, () => {
    const m = makePBRMaps(79, { cells: 32, strength: 5, roughBase: 0.6, roughVar: 0.3, repeat: 3 });
    return new MeshPhysicalMaterial({
      color: hex,
      roughness: 1,
      roughnessMap: m.roughnessMap,
      normalMap: m.normalMap,
      normalScale: new Vector2(1.2, 1.2),
      transmission: 0.25,
      thickness: 0.5,
      sheen: 0.5,
      sheenColor: new Color('#ffffff'),
    });
  });

const vcolMat = (key: string, rough: number, extra: Partial<MeshPhysicalMaterial> = {}) =>
  mat(`vcol${key}`, () => Object.assign(new MeshPhysicalMaterial({ vertexColors: true, roughness: rough }), extra));

// ─── Geometri organik: vegetasi ───────────────────────────────────────────────

function barkPaint(seed: number, base: string) {
  return (p: Vector3, _n: Vector3, c: Color) => {
    const ao = 0.5 + 0.5 * smoothstep(0, 0.5, p.y);
    const grain = 0.82 + fbm3(p.x * 18, p.y * 4, p.z * 18, seed) * 0.3;
    c.set(base).multiplyScalar(ao * grain);
  };
}

function trunkGeo(v: number, r0: number, r1: number, h: number, flare: number): BufferGeometry {
  const g = new CylinderGeometry(r0, r1, h, 14, 12);
  g.translate(0, h / 2, 0);
  deform(
    g,
    (p) => {
      // Batang berlekuk alami + akar yang melebar di dasar
      p.x += Math.sin(p.y * 2.3 + v) * 0.04 * p.y;
      p.z += Math.cos(p.y * 1.7 + v * 2) * 0.035 * p.y;
      if (p.y < 0.2) {
        const a = Math.atan2(p.z, p.x);
        const root = 1 + (0.2 - p.y) * flare * (0.55 + 0.45 * Math.abs(Math.sin(a * 2.5 + v)));
        p.x *= root;
        p.z *= root;
      }
    },
    false,
  );
  organicNoise(g, [0.014, 0, 0.014], 8, v);
  return paintVertices(g, barkPaint(v, '#4b3a2c'));
}

function pineGeos(v: number, snowy: boolean) {
  const trunk = geo(`pineTrunk${v}`, () => trunkGeo(v, 0.045, 0.11, 0.9, 2.2));
  const canopy = geo(`pineCanopy${v}${snowy}`, () => {
    const tiers: BufferGeometry[] = [];
    const N = 5;
    for (let k = 0; k < N; k++) {
      const t = k / (N - 1);
      const r = 0.78 - t * 0.56;
      const h = 0.62 - t * 0.18;
      const y0 = 0.42 + t * 1.25;
      const c = new ConeGeometry(r, h, 24, 5);
      c.translate(0, y0 + h / 2, 0);
      // Ujung dahan menjuntai ke bawah
      deform(c, (p) => {
        const e = Math.hypot(p.x, p.z) / r;
        p.y -= e * e * 0.14;
      }, false);
      tiers.push(c);
    }
    const m = merge(tiers);
    deform(m, (p) => {
      const a = Math.atan2(p.z, p.x);
      const rr = Math.hypot(p.x, p.z);
      const clump = 0.09 * Math.pow(Math.abs(Math.sin(a * 6 + v + p.y * 2)), 3);
      p.x += Math.cos(a) * clump * rr;
      p.z += Math.sin(a) * clump * rr;
    }, false);
    organicNoise(m, [0.07, 0.05, 0.07], 3.2, v + 5);
    return paintVertices(m, (p, n, c) => {
      const rr = Math.hypot(p.x, p.z);
      const hN = clamp01((p.y - 0.4) / 1.9);
      const outer = clamp01(rr / 0.7);
      const ao = 0.32 + 0.68 * (0.55 * outer + 0.45 * hN) * (0.78 + 0.22 * n.y);
      c.set('#22331c').lerp(tint('#4a6436'), clamp01(hN * 0.55 + fbm3(p.x * 5, p.y * 5, p.z * 5, v) * 0.3 + 0.15)).multiplyScalar(ao);
      if (snowy) {
        const s = smoothstep(0.25, 0.65, n.y + fbm3(p.x * 8, p.y * 8, p.z * 8, v) * 0.25);
        c.lerp(tint('#f2f7fb'), s * 0.95);
      }
    });
  });
  return { trunk, canopy };
}

function Pine({ v, snowy = false }: { v: number; snowy?: boolean }) {
  const { trunk, canopy } = pineGeos(v % 3, snowy);
  return (
    <group>
      <mesh geometry={trunk} material={barkMat()} castShadow receiveShadow />
      <mesh geometry={canopy} material={leafMat()} castShadow receiveShadow />
    </group>
  );
}

function Oak({ v }: { v: number }) {
  const k = v % 3;
  const trunk = geo(`oakTrunk${k}`, () => trunkGeo(k + 7, 0.07, 0.17, 1.05, 3.2));
  const canopy = geo(`oakCanopy${k}`, () => {
    const blobs: [number, number, number, number][] = [
      [0, 1.38, 0, 0.62],
      [0.44, 1.16, 0.12, 0.46],
      [-0.4, 1.22, -0.15, 0.48],
      [0.06, 1.74, 0.04, 0.42],
      [0.1, 1.26, -0.44, 0.42],
      [-0.16, 1.3, 0.42, 0.44],
    ];
    const m = merge(
      blobs.map(([x, y, z, r]) => {
        const g = new IcosahedronGeometry(r, 3);
        g.translate(x, y, z);
        return g;
      }),
    );
    organicNoise(m, 0.13, 2.4, k + 41);
    return paintVertices(m, (p, n, c) => {
      const under = smoothstep(-0.6, 0.6, n.y);
      const inner = clamp01(Math.hypot(p.x, p.z) / 0.8);
      const ao = 0.3 + 0.7 * (0.6 * under + 0.4 * inner);
      c.set('#2d4524').lerp(tint('#5b7a3c'), clamp01(0.4 + fbm3(p.x * 4, p.y * 4, p.z * 4, k) * 0.6)).multiplyScalar(ao);
    });
  });
  return (
    <group>
      <mesh geometry={trunk} material={barkMat()} castShadow receiveShadow />
      <mesh geometry={canopy} material={leafMat()} castShadow receiveShadow />
    </group>
  );
}

function GrassTuft({ v }: { v: number }) {
  const g = geo(`tuft${v % 2}`, () => {
    const rand = rng(900 + (v % 2));
    const blades: BufferGeometry[] = [];
    for (let i = 0; i < 46; i++) {
      const h = 0.25 + rand() * 0.35;
      const b = new PlaneGeometry(0.035, h, 1, 4);
      b.translate(0, h / 2, 0);
      const lean = (rand() - 0.5) * 0.9;
      deform(b, (p) => {
        const t = p.y / h;
        p.x *= 1 - t * 0.85; // meruncing
        p.z += t * t * lean * 0.35; // melengkung
      }, false);
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 0.35;
      b.rotateY(a);
      b.translate(Math.cos(a) * r, 0, Math.sin(a) * r);
      blades.push(b);
    }
    const m = merge(blades);
    return paintVertices(m, (p, _n, c) => {
      c.set('#2c4a22').lerp(tint('#7d9a4e'), clamp01(p.y / 0.55)).multiplyScalar(0.55 + 0.45 * clamp01(p.y / 0.3));
    });
  });
  return <mesh geometry={g} material={grassMat()} castShadow receiveShadow />;
}

function Mushrooms() {
  const stem = geo('mStem', () => {
    const g = new CylinderGeometry(0.07, 0.095, 0.34, 18, 6);
    g.translate(0, 0.17, 0);
    deform(g, (p) => {
      const bulge = 1 + Math.sin((p.y / 0.34) * Math.PI) * 0.15;
      p.x *= bulge;
      p.z *= bulge;
    });
    return paintVertices(g, (p, _n, c) => c.set('#e9dcc4').multiplyScalar(0.6 + 0.4 * clamp01(p.y / 0.3)));
  });
  const cap = geo('mCap', () => {
    const g = new SphereGeometry(0.27, 36, 18, 0, Math.PI * 2, 0, Math.PI / 1.85);
    g.scale(1, 0.62, 1);
    g.translate(0, 0.3, 0);
    organicNoise(g, 0.018, 7, 3);
    return paintVertices(g, (p, n, c) => {
      const spot = noise3(p.x * 22, p.y * 22, p.z * 22, 5) > 0.78 && n.y > 0.1;
      c.set(spot ? '#efe6d6' : '#9e2a1c').multiplyScalar(n.y < 0 ? 0.45 : 0.75 + 0.25 * n.y);
    });
  });
  return (
    <group>
      {[[0, 0, 1], [0.48, 0.25, 0.62], [-0.38, 0.3, 0.74]].map(([x, z, s], i) => (
        <group key={i} position={[x!, 0, z!]} scale={s} rotation={[0, i * 1.7, (i - 1) * 0.08]}>
          <mesh geometry={stem} material={vcolMat('stem', 0.8)} castShadow receiveShadow />
          <mesh geometry={cap} material={vcolMat('cap', 0.45, { clearcoat: 0.3 })} castShadow receiveShadow />
        </group>
      ))}
    </group>
  );
}

function Log() {
  const g = geo('log', () => {
    const c = new CylinderGeometry(0.15, 0.17, 1.0, 18, 8);
    organicNoise(c, [0.02, 0, 0.02], 6, 19);
    return paintVertices(c, (p, n, col) => {
      if (Math.abs(n.y) > 0.8) {
        const r = Math.hypot(p.x, p.z);
        const ring = 0.5 + 0.5 * Math.sin(r * 90);
        col.set('#a07a4e').lerp(tint('#6e4d2c'), ring * 0.6 + (r > 0.14 ? 0.6 : 0));
      } else {
        barkPaint(19, '#46352a')(new Vector3(p.x, 0.5, p.z), n, col);
        col.lerp(tint('#4f6b2e'), smoothstep(0.55, 0.95, -p.x / 0.17) * 0.6); // lumut
      }
    });
  });
  return (
    <mesh geometry={g} material={barkMat()} position={[0, 0.15, 0]} rotation={[0, 0, Math.PI / 2]} castShadow receiveShadow />
  );
}

type RockPalette = 'moss' | 'snow' | 'basalt' | 'space' | 'sand';

function rockGeo(v: number, palette: RockPalette): BufferGeometry {
  return geo(`rock${v}${palette}`, () => {
    const g = new IcosahedronGeometry(1, 4);
    deform(g, (p) => {
      const len = p.length();
      const nx = p.x / len;
      const ny = p.y / len;
      const nz = p.z / len;
      const d = 1 + fbm3(nx * 1.6, ny * 1.6, nz * 1.6, v) * 0.24 + (ridged3(nx * 2.4, ny * 2.4, nz * 2.4, v + 3) - 0.5) * 0.32;
      p.set(nx * d, ny * d * 0.72, nz * d);
      if (p.y < -0.22) p.y = -0.22 + (p.y + 0.22) * 0.25; // dasar rata menempel tanah
    });
    return paintVertices(g, (p, n, c) => {
      const var1 = fbm3(p.x * 3, p.y * 3, p.z * 3, v + 9);
      const ao = 0.45 + 0.55 * smoothstep(-0.25, 0.5, p.y);
      switch (palette) {
        case 'moss':
          c.set('#6b665c').lerp(tint('#8e887c'), clamp01(var1 + 0.5)).multiplyScalar(ao);
          c.lerp(tint('#3f5a2a'), smoothstep(0.45, 0.85, n.y + var1 * 0.3) * 0.85);
          break;
        case 'snow':
          c.set('#5d636a').lerp(tint('#8a929a'), clamp01(var1 + 0.5)).multiplyScalar(ao);
          c.lerp(tint('#f4f8fb'), smoothstep(0.3, 0.7, n.y + var1 * 0.3));
          break;
        case 'basalt':
          c.set('#1c1816').lerp(tint('#3a322d'), clamp01(var1 + 0.5)).multiplyScalar(ao);
          break;
        case 'space':
          c.set('#3a3a40').lerp(tint('#6b6660'), clamp01(var1 + 0.5)).multiplyScalar(0.5 + 0.5 * clamp01(n.y + 0.6));
          break;
        default:
          c.set('#b9a58a').lerp(tint('#8f7c64'), clamp01(var1 + 0.5)).multiplyScalar(ao);
      }
    });
  });
}

function Rock({ v, palette, scale = 0.5 }: { v: number; palette: RockPalette; scale?: number }) {
  return (
    <mesh
      geometry={rockGeo(v % 4, palette)}
      material={rockMat()}
      position={[0, scale * 0.2, 0]}
      scale={scale}
      castShadow
      receiveShadow
    />
  );
}

function Pond() {
  return (
    <group>
      <mesh position={[0, 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]} material={waterMat()} receiveShadow>
        <circleGeometry args={[0.95, 48]} />
      </mesh>
      {Array.from({ length: 11 }, (_, i) => {
        const a = (i / 11) * Math.PI * 2;
        return (
          <group key={i} position={[Math.cos(a) * 1.02, 0, Math.sin(a) * 1.02]} rotation={[0, a * 2.3, 0]}>
            <Rock v={i} palette="moss" scale={0.16 + (i % 3) * 0.04} />
          </group>
        );
      })}
    </group>
  );
}

function Forest() {
  const props = useMemo(() => scatter(34, 11), []);
  return (
    <>
      {props.map((p, i) => {
        const k = i % 10;
        return (
          <Spot key={i} p={p}>
            {k <= 3 ? (
              <Pine v={i} />
            ) : k <= 5 ? (
              <Oak v={i} />
            ) : k === 6 ? (
              <group>
                <Rock v={i} palette="moss" scale={0.55} />
                <group position={[0.55, 0, 0.2]}>
                  <GrassTuft v={i} />
                </group>
              </group>
            ) : k === 7 ? (
              <GrassTuft v={i} />
            ) : k === 8 ? (
              i % 20 === 8 ? <Pond /> : <Mushrooms />
            ) : (
              <group>
                <Log />
                <group position={[-0.4, 0, 0.35]}>
                  <GrassTuft v={i + 1} />
                </group>
              </group>
            )}
          </Spot>
        );
      })}
    </>
  );
}

// ─── Candy (permen mengkilap realistis) ───────────────────────────────────────

const CANDY = ['#d9344a', '#f0b429', '#2f8fd6', '#8b5cf6', '#22a06b', '#f27a1a'];

function stripeTexture(key: string, a: string, b: string, diagonal: boolean, spiral = false): CanvasTexture {
  const cached = _stripe.get(key);
  if (cached) return cached;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = a;
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = b;
  if (spiral) {
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      for (let t = 0; t <= 1; t += 0.01) {
        const ang = t * Math.PI * 4 + (i / 6) * Math.PI * 2;
        const r = t * S * 0.5;
        const x = S / 2 + Math.cos(ang) * r;
        const y = S / 2 + Math.sin(ang) * r;
        if (t === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = 14;
      ctx.strokeStyle = b;
      ctx.stroke();
    }
  } else {
    for (let i = -S; i < S * 2; i += 48) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 22, 0);
      ctx.lineTo(i + 22 + (diagonal ? S : 0), S);
      ctx.lineTo(i + (diagonal ? S : 0), S);
      ctx.fill();
    }
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  _stripe.set(key, t);
  return t;
}
const _stripe = new Map<string, CanvasTexture>();

const texCandyMat = (key: string, map: CanvasTexture, repeat: [number, number]) =>
  mat(`texCandy${key}`, () => {
    const m = map.clone();
    m.repeat.set(repeat[0], repeat[1]);
    m.needsUpdate = true;
    return new MeshPhysicalMaterial({ map: m, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.06, transmission: 0.12, thickness: 0.3 });
  });

function Lollipop({ c }: { c: string }) {
  const disk = geo('lolliDisk', () => {
    const g = new CylinderGeometry(0.5, 0.5, 0.12, 64, 1);
    g.rotateX(Math.PI / 2);
    deform(g, (p) => {
      const r = Math.hypot(p.x, p.y) / 0.5;
      p.z *= 1 - r * r * 0.35; // tepi membulat
    });
    return g;
  });
  return (
    <group>
      <mesh position={[0, 0.7, 0]} material={vcolMat('stick', 0.6)} castShadow>
        <cylinderGeometry args={[0.035, 0.035, 1.4, 16]} />
      </mesh>
      <mesh
        geometry={disk}
        material={texCandyMat(`lolli${c}`, stripeTexture(`spiral${c}`, '#fdf6ec', c, false, true), [1, 1])}
        position={[0, 1.5, 0]}
        castShadow
        receiveShadow
      />
    </group>
  );
}

function Cupcake({ c }: { c: string }) {
  const wrapper = geo('cupWrap', () => {
    const g = new CylinderGeometry(0.46, 0.33, 0.5, 72, 2, true);
    g.translate(0, 0.25, 0);
    deform(g, (p) => {
      const a = Math.atan2(p.z, p.x);
      const pleat = 1 + Math.sin(a * 24) * 0.035;
      p.x *= pleat;
      p.z *= pleat;
    });
    return g;
  });
  const frosting = geo('cupFrost', () => {
    const pts: Vector2[] = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const r = (0.5 - t * 0.48) * (1 + Math.sin(t * Math.PI * 7) * 0.08);
      pts.push(new Vector2(Math.max(r, 0.001), t * 0.62));
    }
    const g = new LatheGeometry(pts, 64);
    g.translate(0, 0.46, 0);
    deform(g, (p) => {
      // Ulir krim (twist)
      const a = (p.y - 0.46) * 5;
      const x = p.x * Math.cos(a) - p.z * Math.sin(a);
      const z = p.x * Math.sin(a) + p.z * Math.cos(a);
      const rib = 1 + Math.sin(Math.atan2(z, x) * 8) * 0.06;
      p.x = x * rib;
      p.z = z * rib;
    });
    return g;
  });
  return (
    <group>
      <mesh geometry={wrapper} material={mat(`wrap${c}`, () => new MeshStandardMaterial({ color: c, roughness: 0.7, side: DoubleSide }))} castShadow receiveShadow />
      <mesh position={[0, 0.02, 0]} material={vcolMat('cake', 0.9)}>
        <cylinderGeometry args={[0.33, 0.33, 0.04, 32]} />
      </mesh>
      <mesh geometry={frosting} material={candyMat('#fbe7ef', 0.35)} castShadow receiveShadow />
      <mesh position={[0, 1.14, 0]} material={candyMat('#a3121f', 0.08)} castShadow>
        <sphereGeometry args={[0.09, 24, 16]} />
      </mesh>
    </group>
  );
}

function Gumdrops({ c }: { c: string }) {
  const g = geo('gumdrop', () => {
    const s = new SphereGeometry(1, 40, 20, 0, Math.PI * 2, 0, Math.PI / 1.9);
    deform(s, (p) => {
      p.y *= 1.15;
      const w = 1 + (1 - p.y) * 0.12;
      p.x *= w;
      p.z *= w;
    });
    return s;
  });
  return (
    <group>
      {[[0, 0, 0.5], [0.62, 0.25, 0.34], [-0.46, -0.3, 0.36], [0.2, -0.56, 0.28]].map(([x, z, r], i) => (
        <mesh key={i} geometry={g} material={sugarMat(CANDY[(CANDY.indexOf(c) + i) % CANDY.length]!)} position={[x!, 0, z!]} scale={r} castShadow receiveShadow />
      ))}
    </group>
  );
}

function CandyCane() {
  const g = geo('cane', () => {
    const pts = [new Vector3(0, 0, 0), new Vector3(0, 0.8, 0), new Vector3(0, 1.3, 0)];
    for (let i = 1; i <= 10; i++) {
      const a = (i / 10) * Math.PI;
      pts.push(new Vector3(0.2 - Math.cos(a) * 0.2, 1.3 + Math.sin(a) * 0.2, 0));
    }
    pts.push(new Vector3(0.4, 1.1, 0));
    return new TubeGeometry(new CatmullRomCurve3(pts), 120, 0.07, 20, false);
  });
  return <mesh geometry={g} material={texCandyMat('cane', stripeTexture('caneStripe', '#fbf7f2', '#c8102e', true), [10, 1])} castShadow receiveShadow />;
}

function Donut() {
  const icing = geo('donutIcing', () => {
    const t = new TorusGeometry(0.42, 0.205, 32, 72);
    deform(t, (p) => {
      // Hanya permukaan atas yang tertutup glasir, dengan tetesan bergelombang
      const a = Math.atan2(p.y, p.x);
      const drip = Math.sin(a * 9) * 0.03;
      if (p.z < -0.02 + drip) p.z = -0.02 + drip + (p.z + 0.02) * 0.05;
      p.z += 0.012;
    });
    return t;
  });
  const sprinkles = geo('sprinkles', () => {
    const rand = rng(1234);
    const list: BufferGeometry[] = [];
    for (let i = 0; i < 34; i++) {
      const s = new CapsuleGeometry(0.012, 0.05, 4, 8);
      s.rotateZ(rand() * Math.PI);
      s.rotateX(Math.PI / 2);
      const a = rand() * Math.PI * 2;
      const r = 0.3 + rand() * 0.24;
      s.translate(Math.cos(a) * r, Math.sin(a) * r, 0.2);
      const col = new Color(CANDY[i % CANDY.length]!);
      const n = s.getAttribute('position').count;
      const arr = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        arr[k * 3] = col.r;
        arr[k * 3 + 1] = col.g;
        arr[k * 3 + 2] = col.b;
      }
      s.setAttribute('color', new Float32BufferAttribute(arr, 3));
      list.push(s);
    }
    return merge(list);
  });
  return (
    <group position={[0, 0.2, 0]} rotation={[-Math.PI / 2.1, 0, 0]}>
      <mesh material={mat('dough', () => new MeshStandardMaterial({ color: '#c98a45', roughness: 0.75, normalMap: makePBRMaps(97, { cells: 20, strength: 2 }).normalMap }))} castShadow receiveShadow>
        <torusGeometry args={[0.42, 0.2, 32, 72]} />
      </mesh>
      <mesh geometry={icing} material={candyMat('#e8749d', 0.18)} castShadow />
      <mesh geometry={sprinkles} material={vcolMat('sprinkle', 0.35, { clearcoat: 1 })} />
    </group>
  );
}

function CottonCandy() {
  const fluff = geo('fluff', () => {
    const m = merge(
      [[0, 1.2, 0, 0.45], [0.3, 1.05, 0.1, 0.32], [-0.28, 1.1, -0.05, 0.34], [0, 1.5, 0, 0.3]].map(([x, y, z, r]) => {
        const g = new IcosahedronGeometry(r!, 3);
        g.translate(x!, y!, z!);
        return g;
      }),
    );
    organicNoise(m, 0.09, 4, 66);
    return paintVertices(m, (p, n, c) => c.set('#f7c6dc').lerp(tint('#bfe3f5'), clamp01(p.x + 0.5)).multiplyScalar(0.75 + 0.25 * n.y));
  });
  return (
    <group>
      <mesh position={[0, 0.5, 0]} material={vcolMat('stick', 0.6)} castShadow>
        <cylinderGeometry args={[0.03, 0.03, 1.0, 12]} />
      </mesh>
      <mesh geometry={fluff} material={vcolMat('fluff', 1, { sheen: 1, sheenColor: new Color('#ffffff'), sheenRoughness: 0.3 })} castShadow receiveShadow />
    </group>
  );
}

function Candy() {
  const props = useMemo(() => scatter(30, 23), []);
  return (
    <>
      {props.map((p, i) => {
        const c = CANDY[i % CANDY.length]!;
        const k = i % 6;
        return (
          <Spot key={i} p={p}>
            {k === 0 ? <Lollipop c={c} /> : k === 1 ? <Cupcake c={c} /> : k === 2 ? <Gumdrops c={c} /> : k === 3 ? <CandyCane /> : k === 4 ? <Donut /> : <CottonCandy />}
          </Spot>
        );
      })}
    </>
  );
}

// ─── Space (planet bertekstur prosedural + atmosfer Fresnel) ──────────────────

function planetMaps(key: string, seed: number, palette: string[], banded: boolean) {
  const hit = _planet.get(key);
  if (hit) return hit;
  const S = 192;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const height = new Float32Array(S * S);
  const cols = palette.map((h) => new Color(h));
  const out = new Color();
  for (let y = 0; y < S; y++) {
    const lat = (y / S - 0.5) * Math.PI;
    for (let x = 0; x < S; x++) {
      const lon = (x / S) * Math.PI * 2;
      const px = Math.cos(lat) * Math.cos(lon);
      const py = Math.sin(lat);
      const pz = Math.cos(lat) * Math.sin(lon);
      let h: number;
      if (banded) {
        const warp = fbm3(px * 3, py * 3, pz * 3, seed) * 0.6;
        h = 0.5 + 0.5 * Math.sin((py + warp * 0.35) * 14 + fbm3(px * 2, py * 6, pz * 2, seed + 1) * 2);
      } else {
        h = clamp01(0.5 + fbm3(px * 2.5, py * 2.5, pz * 2.5, seed, 5) * 0.8);
        const crater = ridged3(px * 4, py * 4, pz * 4, seed + 7);
        h = clamp01(h - smoothstep(0.75, 0.95, crater) * 0.25);
      }
      height[y * S + x] = h;
      const f = h * (cols.length - 1);
      const i0 = Math.min(Math.floor(f), cols.length - 2);
      out.copy(cols[i0]!).lerp(cols[i0 + 1]!, f - i0);
      const idx = (y * S + x) * 4;
      img.data[idx] = out.r * 255;
      img.data[idx + 1] = out.g * 255;
      img.data[idx + 2] = out.b * 255;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const map = new CanvasTexture(c);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const res = { map, normal: heightToNormal(height, S, banded ? 0.6 : 3) };
  _planet.set(key, res);
  return res;
}
const _planet = new Map<string, { map: CanvasTexture; normal: Texture }>();

const atmoMat = (hex: string) =>
  mat(`atmo${hex}`, () =>
    new ShaderMaterial({
      uniforms: { uColor: { value: new Color(hex) } },
      vertexShader: /* glsl */ `
        varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 3.0);
          gl_FragColor = vec4(uColor * 1.8, f);
        }`,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );

function Planet({ position, r, palette, seed, banded, atmo, ring }: {
  position: [number, number, number];
  r: number;
  palette: string[];
  seed: number;
  banded: boolean;
  atmo: string;
  ring?: string;
}) {
  const key = `${seed}`;
  const maps = planetMaps(key, seed, palette, banded);
  const ringGeo = useMemo(() => {
    if (!ring) return null;
    const r1 = r * 1.35;
    const r2 = r * 2.2;
    const g = new RingGeometry(r1, r2, 128, 1);
    const pos = g.getAttribute('position');
    const uv = g.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (Math.hypot(pos.getX(i), pos.getY(i)) - r1) / (r2 - r1), 0.5);
    return g;
  }, [ring, r]);
  const ringMat = useMemo(() => {
    if (!ring) return null;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 4;
    const ctx = c.getContext('2d')!;
    const rand = rng(seed);
    for (let x = 0; x < 256; x++) {
      const a = (0.25 + rand() * 0.6) * Math.sin((x / 256) * Math.PI);
      ctx.fillStyle = ring;
      ctx.globalAlpha = a;
      ctx.fillRect(x, 0, 1, 4);
    }
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    return new MeshStandardMaterial({ map: t, transparent: true, side: DoubleSide, roughness: 0.9, depthWrite: false });
  }, [ring, seed]);
  return (
    <group position={position} rotation={[0.3, seed, 0.15]}>
      <mesh castShadow receiveShadow>
        <sphereGeometry args={[r, 64, 48]} />
        <meshStandardMaterial map={maps.map} normalMap={maps.normal} roughness={0.85} />
      </mesh>
      <mesh scale={1.08} material={atmoMat(atmo)}>
        <sphereGeometry args={[r, 48, 32]} />
      </mesh>
      {ringGeo && ringMat && <mesh geometry={ringGeo} material={ringMat} rotation={[Math.PI / 2.3, 0, 0]} />}
    </group>
  );
}

function Space({ animate }: { animate: boolean }) {
  const rocks = useMemo(() => scatter(18, 37, 15, 4.6), []);
  const ref = useRef<Group>(null);
  useFrame((_, dt) => {
    const g = ref.current;
    if (!g || !animate) return;
    g.children.forEach((c, i) => {
      c.rotation.y += dt * (0.06 + (i % 5) * 0.025);
      c.rotation.x += dt * 0.03;
    });
  });
  return (
    <>
      <Planet position={[13, 1.6, -3.5]} r={2.0} palette={['#3b2a55', '#7a5a9a', '#d8c2a0', '#9b6b4a']} seed={3} banded atmo="#b9a3ff" ring="#d9c7a8" />
      <Planet position={[-12.8, 1.8, 3.5]} r={1.3} palette={['#123a5c', '#2a6fa0', '#c9d9e3', '#5f8a6a']} seed={8} banded={false} atmo="#7fc4ff" />
      <Planet position={[12.5, 0.7, -12.5]} r={0.6} palette={['#5a4632', '#8d7a62', '#c2b39a']} seed={13} banded={false} atmo="#ffd59a" />
      <Planet position={[-12, 1.2, 12]} r={0.9} palette={['#5a1f1a', '#a8462c', '#e09a64']} seed={21} banded atmo="#ff9a7a" ring="#e7b9a0" />
      <group ref={ref}>
        {rocks.map((p, i) => (
          <group key={i} position={[p[0], 0.5 + (i % 4) * 0.45, p[1]]} rotation={[p[3] * 0.3, p[3], 0]} scale={p[2] * 0.45}>
            <mesh geometry={rockGeo(i % 4, 'space')} material={rockMat()} castShadow receiveShadow />
            {i % 3 === 0 && (
              <>
                <mesh position={[0.15, 0.55, 0]} rotation={[0, 0, 0.2]} material={crystalMat('#5fe3ff')}>
                  <octahedronGeometry args={[0.22, 0]} />
                </mesh>
                <mesh position={[-0.25, 0.45, 0.12]} rotation={[0, 0, -0.35]} scale={[0.6, 1.4, 0.6]} material={crystalMat('#e57bff')}>
                  <octahedronGeometry args={[0.16, 0]} />
                </mesh>
              </>
            )}
          </group>
        ))}
      </group>
    </>
  );
}

// ─── Lava (gunung berapi berundak, kolom basal, aliran lava berpijar) ─────────

const VOLC_TOP = 2.25;
const VOLC_BASE = 1.8;
const VOLC_RIM = 0.46;
const volcR = (t: number) => {
  const smooth = VOLC_BASE * Math.pow(1 - t, 1.35) + VOLC_RIM * t;
  const steps = 6;
  const s = Math.floor(t * steps) / steps;
  const stepped = VOLC_BASE * Math.pow(1 - s, 1.35) + VOLC_RIM * s;
  return smooth * 0.62 + stepped * 0.38;
};

function volcanoDeform(g: BufferGeometry) {
  return organicNoise(g, [0.12, 0.05, 0.12], 1.3, 501);
}

function Volcano() {
  const body = geo('volcano', () => {
    const pts: Vector2[] = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      pts.push(new Vector2(volcR(t), t * VOLC_TOP));
    }
    pts.push(new Vector2(VOLC_RIM * 0.88, VOLC_TOP + 0.03));
    pts.push(new Vector2(VOLC_RIM * 0.72, VOLC_TOP - 0.12));
    pts.push(new Vector2(VOLC_RIM * 0.5, VOLC_TOP - 0.26));
    pts.push(new Vector2(0.001, VOLC_TOP - 0.28));
    const g = new LatheGeometry(pts, 64);
    volcanoDeform(g);
    deform(g, (p) => {
      // Parit/lembah erosi vertikal
      const a = Math.atan2(p.z, p.x);
      const gully = ridged3(Math.cos(a) * 3, p.y * 0.8, Math.sin(a) * 3, 77) * 0.08;
      const r = Math.hypot(p.x, p.z);
      if (r > 0.3) {
        p.x -= Math.cos(a) * gully;
        p.z -= Math.sin(a) * gully;
      }
    });
    return paintVertices(g, (p, n, c) => {
      const hN = clamp01(p.y / VOLC_TOP);
      const v = fbm3(p.x * 3, p.y * 3, p.z * 3, 9);
      c.set('#3b3530').lerp(tint('#1a1614'), clamp01(hN * 0.9 + v * 0.3));
      c.multiplyScalar(0.55 + 0.45 * clamp01(n.y + 0.4));
      const heat = smoothstep(VOLC_TOP - 0.35, VOLC_TOP, p.y);
      c.lerp(tint('#6a2a12'), heat * 0.7);
    });
  });
  const flows = geo('lavaFlows', () => {
    const list: BufferGeometry[] = [];
    [0.4, 2.3, 4.1].forEach((a0, k) => {
      const pts: Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const t = 0.97 - (i / 24) * 0.85;
        const a = a0 + Math.sin(t * 9 + k) * 0.12;
        const r = volcR(t) + 0.025;
        pts.push(new Vector3(Math.cos(a) * r, t * VOLC_TOP, Math.sin(a) * r));
      }
      list.push(new TubeGeometry(new CatmullRomCurve3(pts), 48, 0.045, 8, false));
    });
    return volcanoDeform(merge(list));
  });
  return (
    <group>
      <mesh geometry={body} material={rockMat()} castShadow receiveShadow />
      <mesh geometry={flows} material={lavaMat()} />
      <mesh position={[0, VOLC_TOP - 0.2, 0]} rotation={[-Math.PI / 2, 0, 0]} material={lavaMat()}>
        <circleGeometry args={[VOLC_RIM * 0.66, 40]} />
      </mesh>
    </group>
  );
}

function BasaltColumns({ v }: { v: number }) {
  const g = geo(`basalt${v % 2}`, () => {
    const rand = rng(700 + (v % 2));
    const list: BufferGeometry[] = [];
    const cols: Color[] = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + rand();
      const d = i === 0 ? 0 : 0.28 + rand() * 0.18;
      const h = 0.35 + rand() * 0.9 * (1 - d);
      const r = 0.15 + rand() * 0.04;
      const c = new CylinderGeometry(r, r * 1.04, h, 6, 1).toNonIndexed();
      c.rotateY(rand());
      c.translate(Math.cos(a) * d, h / 2, Math.sin(a) * d);
      list.push(c);
      cols.push(new Color('#262220').lerp(new Color('#3d3631'), rand()));
    }
    const m = merge(list);
    m.computeVertexNormals();
    return paintVertices(m, (p, n, c) => {
      c.set('#2a2522').lerp(tint('#4a413a'), clamp01(fbm3(p.x * 6, p.y * 6, p.z * 6, 2) + 0.5));
      if (n.y > 0.9) c.lerp(tint('#5a4f47'), 0.5);
      c.multiplyScalar(0.55 + 0.45 * clamp01(p.y / 0.8));
    });
  });
  return <mesh geometry={g} material={rockMat()} castShadow receiveShadow />;
}

function Spire({ v }: { v: number }) {
  const g = geo(`spire${v % 2}`, () => {
    const c = new ConeGeometry(0.38, 1.8, 18, 14);
    c.translate(0, 0.9, 0);
    deform(c, (p) => {
      const t = p.y / 1.8;
      const a = Math.atan2(p.z, p.x) + t * 0.8;
      const rr = Math.hypot(p.x, p.z) * (1 + (ridged3(Math.cos(a) * 2, p.y * 2, Math.sin(a) * 2, v) - 0.5) * 0.7);
      p.x = Math.cos(a) * rr + Math.sin(t * 3 + v) * 0.08 * t;
      p.z = Math.sin(a) * rr;
    });
    return paintVertices(c, (p, n, col) => {
      col.set('#1d1917').lerp(tint('#3a312b'), clamp01(fbm3(p.x * 5, p.y * 5, p.z * 5, v) + 0.5)).multiplyScalar(0.5 + 0.5 * clamp01(n.y + 0.5));
    });
  });
  return <mesh geometry={g} material={rockMat()} castShadow receiveShadow />;
}

function MagmaPool() {
  const crust = geo('magmaCrust', () => {
    const t = new TorusGeometry(0.85, 0.16, 16, 48);
    t.rotateX(Math.PI / 2);
    t.scale(1, 0.5, 0.8);
    organicNoise(t, [0.08, 0.04, 0.08], 3, 31);
    return paintVertices(t, (p, _n, c) => c.set('#221c19').lerp(tint('#5c2a14'), smoothstep(0.75, 0.6, Math.hypot(p.x, p.z / 0.8))));
  });
  return (
    <group>
      <mesh geometry={crust} material={rockMat()} castShadow receiveShadow />
      <mesh position={[0, 0.04, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[1, 0.8, 1]} material={lavaMat()}>
        <circleGeometry args={[0.8, 40]} />
      </mesh>
    </group>
  );
}

function Lava() {
  const props = useMemo(() => scatter(26, 51), []);
  return (
    <>
      {props.map((p, i) => {
        const k = i % 6;
        return (
          <Spot key={i} p={p}>
            {k === 0 ? <Volcano /> : k === 1 || k === 4 ? <BasaltColumns v={i} /> : k === 2 ? <MagmaPool /> : k === 3 ? <Spire v={i} /> : <Rock v={i} palette="basalt" scale={0.6} />}
          </Spot>
        );
      })}
    </>
  );
}

// ─── Ice (bongkahan es transparan refraktif, salju, pinus bersalju) ──────────

function IceShards({ v }: { v: number }) {
  const g = geo(`shards${v % 2}`, () => {
    const rand = rng(300 + (v % 2));
    const list: BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const h = 0.6 + rand() * 1.1;
      const r = 0.12 + rand() * 0.16;
      const c = new ConeGeometry(r, h, 6, 3).toNonIndexed();
      c.translate(0, h / 2, 0);
      c.rotateZ((rand() - 0.5) * 0.7);
      c.rotateX((rand() - 0.5) * 0.5);
      const a = rand() * Math.PI * 2;
      const d = i === 0 ? 0 : 0.15 + rand() * 0.25;
      c.translate(Math.cos(a) * d, 0, Math.sin(a) * d);
      list.push(c);
    }
    // Retakan permukaan tipis; normal tetap per-segi (es alami bersegi tajam)
    return organicNoise(merge(list), 0.025, 5, 12, false);
  });
  return <mesh geometry={g} material={iceMat()} castShadow />;
}

function IceChunk({ v }: { v: number }) {
  const g = geo(`chunk${v % 3}`, () => {
    const c = new IcosahedronGeometry(0.6, 1);
    organicNoise(c, 0.18, 1.6, 40 + (v % 3), false);
    deform(c, (p) => {
      if (p.y < -0.2) p.y = -0.2 + (p.y + 0.2) * 0.2;
    }, false);
    return c;
  });
  return <mesh geometry={g} material={iceMat()} position={[0, 0.2, 0]} castShadow />;
}

function SnowMound({ v }: { v: number }) {
  const g = geo(`snow${v % 2}`, () => {
    const s = new SphereGeometry(0.8, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
    s.scale(1.2, 0.5, 1);
    organicNoise(s, [0.12, 0.08, 0.12], 1.8, 60 + (v % 2));
    return paintVertices(s, (p, n, c) => {
      c.set('#f6f9fc').multiplyScalar(0.72 + 0.28 * clamp01(n.y));
      c.lerp(tint('#bcd3e6'), smoothstep(0.15, 0, p.y) * 0.4); // bayangan biru di kaki salju
    });
  });
  return <mesh geometry={g} material={snowMat()} castShadow receiveShadow />;
}

function Ice() {
  const props = useMemo(() => scatter(32, 67), []);
  return (
    <>
      {props.map((p, i) => {
        const k = i % 7;
        return (
          <Spot key={i} p={p}>
            {k === 0 || k === 4 ? (
              <Pine v={i} snowy />
            ) : k === 1 ? (
              <IceShards v={i} />
            ) : k === 2 ? (
              <IceChunk v={i} />
            ) : k === 3 ? (
              <Rock v={i} palette="snow" scale={0.6} />
            ) : (
              <SnowMound v={i} />
            )}
          </Spot>
        );
      })}
    </>
  );
}

// ─── Lingkungan (cahaya warna per arena) ──────────────────────────────────────

export const ARENA_LIGHT: Readonly<Record<ArenaSkinId, { sky: string; ground: string; sun: string; sunI: number; hemiI: number }>> = {
  classic: { sky: '#d6f1f2', ground: '#b59c74', sun: '#ffe2b5', sunI: 2.3, hemiI: 0.85 },
  forest: { sky: '#cfe0c4', ground: '#3b3a24', sun: '#ffe6b0', sunI: 2.4, hemiI: 0.7 },
  candy: { sky: '#fbe3ee', ground: '#d98aa8', sun: '#fff4f0', sunI: 2.3, hemiI: 0.85 },
  space: { sky: '#a5b4fc', ground: '#1e1b4b', sun: '#dfe4ff', sunI: 2.1, hemiI: 0.6 },
  lava: { sky: '#d98a5a', ground: '#3a1208', sun: '#ffb070', sunI: 2.0, hemiI: 0.6 },
  ice: { sky: '#e0f2fe', ground: '#8fb8d4', sun: '#f4f9ff', sunI: 2.5, hemiI: 0.85 },
};

export function ArenaScenery({ animate }: { animate: boolean }) {
  const { arenaDef } = useCustomization();
  const id = arenaDef.id;
  if (id === 'classic') return null;
  return (
    <>
      <TerrainPlane id={id} animate={animate} />
      {id === 'forest' && <Forest />}
      {id === 'candy' && <Candy />}
      {id === 'space' && <Space animate={animate} />}
      {id === 'lava' && <Lava />}
      {id === 'ice' && <Ice />}
    </>
  );
}
