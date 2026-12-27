/**
 * organic.ts
 *
 * Utilitas prosedural untuk visual realistis:
 *  - noise / fbm / ridged 3D deterministik
 *  - displacement organik berbasis posisi (tanpa retak di sambungan UV)
 *  - penghalusan normal lintas sambungan (smooth shading, tanpa flatShading)
 *  - pewarnaan vertex (albedo + ambient occlusion terpanggang)
 *  - generator peta PBR tileable (normal, roughness) dan normal map dari kanvas
 */

import {
  BufferGeometry,
  Color,
  DataTexture,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector3,
  type Texture,
} from 'three';
import { registerCanvasTexture } from './boardTextures';

// ─── Noise ────────────────────────────────────────────────────────────────────

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177) + Math.imul(seed, 144665)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Value noise 3D halus, rentang 0..1. */
export function noise3(x: number, y: number, z: number, seed = 0): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = fade(x - xi);
  const yf = fade(y - yi);
  const zf = fade(z - zi);
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), xf), lerp(c(0, 1, 0), c(1, 1, 0), xf), yf),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), xf), lerp(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf,
  );
}

/** Fractal Brownian Motion, rentang kira-kira -1..1. */
export function fbm3(x: number, y: number, z: number, seed = 0, octaves = 4): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * (noise3(x * freq, y * freq, z * freq, seed + i * 17) * 2 - 1);
    norm += amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Ridged noise (puncak tajam), rentang 0..1 — cocok untuk tebing & retakan batu. */
export function ridged3(x: number, y: number, z: number, seed = 0, octaves = 4): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise3(x * freq, y * freq, z * freq, seed + i * 29) * 2 - 1);
    sum += amp * n * n;
    norm += amp;
    freq *= 2.1;
    amp *= 0.5;
  }
  return sum / norm;
}

// ─── Geometri organik ─────────────────────────────────────────────────────────

const _p = new Vector3();

/**
 * Menggeser setiap vertex dengan fungsi berbasis POSISI, sehingga vertex kembar
 * di sambungan UV mendapat offset identik (tanpa retakan), lalu menghitung ulang
 * normal halus lintas sambungan.
 */
export function deform(
  geo: BufferGeometry,
  fn: (p: Vector3, i: number) => void,
  smooth = true,
): BufferGeometry {
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    _p.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    fn(_p, i);
    pos.setXYZ(i, _p.x, _p.y, _p.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  if (smooth) smoothSeams(geo);
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/** Displacement vektor fbm organik (amplitudo per sumbu). */
export function organicNoise(
  geo: BufferGeometry,
  amp: number | [number, number, number],
  freq: number,
  seed: number,
  smooth = true,
): BufferGeometry {
  const [ax, ay, az] = typeof amp === 'number' ? [amp, amp, amp] : amp;
  return deform(
    geo,
    (p) => {
      const x = p.x * freq;
      const y = p.y * freq;
      const z = p.z * freq;
      p.x += fbm3(x, y, z, seed) * ax;
      p.y += fbm3(x + 31.7, y + 11.3, z + 7.1, seed) * ay;
      p.z += fbm3(x + 5.9, y + 47.2, z + 19.4, seed) * az;
    },
    smooth,
  );
}

/** Rata-ratakan normal vertex yang posisinya sama (menghilangkan garis sambungan & facet). */
export function smoothSeams(geo: BufferGeometry): void {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  if (!nor) return;
  const acc = new Map<string, [number, number, number]>();
  const key = (i: number) =>
    `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
  for (let i = 0; i < pos.count; i++) {
    const k = key(i);
    const a = acc.get(k) ?? [0, 0, 0];
    a[0] += nor.getX(i);
    a[1] += nor.getY(i);
    a[2] += nor.getZ(i);
    acc.set(k, a);
  }
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(key(i))!;
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    nor.setXYZ(i, a[0] / l, a[1] / l, a[2] / l);
  }
  nor.needsUpdate = true;
}

const _n = new Vector3();
const _c = new Color();

/** Isi atribut warna vertex (albedo × AO) dari fungsi posisi + normal. */
export function paintVertices(
  geo: BufferGeometry,
  fn: (p: Vector3, n: Vector3, out: Color) => void,
): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    _p.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    _n.set(nor.getX(i), nor.getY(i), nor.getZ(i));
    _c.setRGB(1, 1, 1);
    fn(_p, _n, _c);
    colors[i * 3] = _c.r;
    colors[i * 3 + 1] = _c.g;
    colors[i * 3 + 2] = _c.b;
  }
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geo;
}

export const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ─── Peta PBR prosedural ──────────────────────────────────────────────────────

/** Noise 2D periodik (tileable) dengan periode `period` sel. */
function periodicNoise2(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = fade(x - xi);
  const yf = fade(y - yi);
  const w = (v: number) => ((v % period) + period) % period;
  const c = (dx: number, dy: number) => hash3(w(xi + dx), w(yi + dy), 0, seed);
  return lerp(lerp(c(0, 0), c(1, 0), xf), lerp(c(0, 1), c(1, 1), xf), yf);
}

function finishData(tex: DataTexture, repeat: number): DataTexture {
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return registerCanvasTexture(tex);
}

/** Konversi heightmap (0..1, tileable) menjadi normal map tangent-space (Sobel). */
export function heightToNormal(height: Float32Array, size: number, strength: number, repeat = 1): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const h = (x: number, y: number) => height[(((y % size) + size) % size) * size + (((x % size) + size) % size)]!;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y - 1) + 2 * h(x + 1, y) + h(x + 1, y + 1) - h(x - 1, y - 1) - 2 * h(x - 1, y) - h(x - 1, y + 1)) * strength;
      const dy = (h(x - 1, y + 1) + 2 * h(x, y + 1) + h(x + 1, y + 1) - h(x - 1, y - 1) - 2 * h(x, y - 1) - h(x + 1, y - 1)) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  return finishData(new DataTexture(data, size, size, RGBAFormat, UnsignedByteType), repeat);
}

export interface PBRMaps {
  readonly normalMap: Texture;
  readonly roughnessMap: Texture;
}

export interface PBRMapOptions {
  readonly cells?: number;
  readonly octaves?: number;
  readonly ridged?: boolean;
  readonly strength?: number;
  readonly roughBase?: number;
  readonly roughVar?: number;
  /** Rentang serat memanjang (kulit kayu): skala sumbu-y sel noise. */
  readonly stretchY?: number;
  readonly repeat?: number;
}

const _pbrCache = new Map<string, PBRMaps>();

/** Normal + roughness map tileable dari fbm/ridged noise. */
export function makePBRMaps(seed: number, o: PBRMapOptions = {}): PBRMaps {
  const key = `${seed}:${JSON.stringify(o)}`;
  const hit = _pbrCache.get(key);
  if (hit) return hit;
  const size = 128;
  const cells = o.cells ?? 8;
  const octaves = o.octaves ?? 4;
  const stretchY = o.stretchY ?? 1;
  const height = new Float32Array(size * size);
  const rough = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      let per = cells;
      for (let k = 0; k < octaves; k++) {
        const u = (x / size) * per;
        const v = (y / size) * Math.max(1, Math.round(per / stretchY));
        let n = periodicNoise2(u, v, per, seed + k * 13);
        if (o.ridged) n = Math.pow(1 - Math.abs(n * 2 - 1), 2);
        sum += n * amp;
        norm += amp;
        amp *= 0.5;
        per *= 2;
      }
      const hv = sum / norm;
      height[y * size + x] = hv;
      const r = clamp01((o.roughBase ?? 0.8) + (hv - 0.5) * 2 * (o.roughVar ?? 0.12));
      const i = (y * size + x) * 4;
      rough[i] = rough[i + 1] = rough[i + 2] = Math.round(r * 255);
      rough[i + 3] = 255;
    }
  }
  const repeat = o.repeat ?? 1;
  const maps: PBRMaps = {
    normalMap: heightToNormal(height, size, o.strength ?? 2.5, repeat),
    roughnessMap: finishData(new DataTexture(rough, size, size, RGBAFormat, UnsignedByteType), repeat),
  };
  _pbrCache.set(key, maps);
  return maps;
}

/** Normal map dari luminansi kanvas albedo (untuk medan yang dilukis prosedural). */
export function normalFromCanvas(src: HTMLCanvasElement, strength: number, repeat: number): DataTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, size, size);
  const px = ctx.getImageData(0, 0, size, size).data;
  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    height[i] = (px[i * 4]! * 0.299 + px[i * 4 + 1]! * 0.587 + px[i * 4 + 2]! * 0.114) / 255;
  }
  return heightToNormal(height, size, strength, repeat);
}
