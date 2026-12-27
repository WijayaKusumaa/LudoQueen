import {
  CanvasTexture,
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  type Texture,
} from 'three';
import { PALETTE } from '../palette';

/** PRNG deterministik agar tekstur identik tiap muat. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Registry untuk me-refresh CanvasTexture jika terjadi WebGL context loss/restore */
const activeCanvasTextures = new Set<Texture>();

export function registerCanvasTexture<T extends Texture>(tex: T): T {
  activeCanvasTextures.add(tex);
  return tex;
}

export function refreshAllCanvasTextures(): void {
  for (const t of activeCanvasTextures) {
    t.needsUpdate = true;
  }
}

/**
 * Konversi heightmap [0..1] ukuran SxS menjadi Normal Map tangent-space (Sobel filter).
 */
function heightToNormalTexture(height: Float32Array, size: number, strength: number): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx]!;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(((-dx * invLen) * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round(((-dy * invLen) * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round(((dz * invLen) * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.needsUpdate = true;
  return registerCanvasTexture(tex);
}

/** Tekstur rumput prosedural yang dapat diulang (blob warna lembut, tanpa noise halus). */
export function makeGrassTexture(): Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D tidak tersedia');
  const rand = mulberry32(20250605);
  ctx.fillStyle = PALETTE.grassLight;
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 70; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 18 + rand() * 38;
    const dark = rand() < 0.55;
    const rgb = dark ? '95,166,70' : '170,214,106';
    const alpha = 0.22 + rand() * 0.2;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, `rgba(${rgb},${alpha})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return registerCanvasTexture(tex);
}

let _grassBump: Texture | null = null;
/** Bump map mikro untuk permukaan rumput/arena agar terasa bertekstur saat kena cahaya. */
export function makeGrassBumpTexture(): Texture {
  if (_grassBump) return _grassBump;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(99123);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const v = Math.floor(95 + rand() * 80);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 2, 3);
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  _grassBump = registerCanvasTexture(tex);
  return _grassBump;
}

export interface StonePBRMaps {
  readonly normalMap: Texture;
  readonly roughnessMap: Texture;
}

let _stonePBR: StonePBRMaps | null = null;
/** Peta PBR (normal + roughness) untuk ubin batu/keramik papan agar memantulkan cahaya realistis. */
export function makeStonePBRMaps(): StonePBRMaps {
  if (_stonePBR) return _stonePBR;
  const size = 128;
  const height = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);
  const rand = mulberry32(441122);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Micro-grain + subtle radial polish
      const n =
        Math.sin(u * Math.PI * 6) * Math.cos(v * Math.PI * 6) * 0.12 +
        (rand() - 0.5) * 0.18;
      // Edge bevel ring
      const edge = Math.min(u, 1 - u, v, 1 - v);
      const bevel = Math.min(edge / 0.08, 1);
      const h = Math.min(Math.max(0.5 + n + bevel * 0.35, 0), 1);
      height[y * size + x] = h;

      const rVal = Math.round((0.68 + (1 - h) * 0.25) * 255);
      const idx = (y * size + x) * 4;
      roughData[idx] = rVal;
      roughData[idx + 1] = rVal;
      roughData[idx + 2] = rVal;
      roughData[idx + 3] = 255;
    }
  }

  const normalMap = heightToNormalTexture(height, size, 1.8);
  const roughnessMap = new DataTexture(roughData, size, size, RGBAFormat, UnsignedByteType);
  roughnessMap.wrapS = roughnessMap.wrapT = RepeatWrapping;
  roughnessMap.magFilter = LinearFilter;
  roughnessMap.minFilter = LinearFilter;
  roughnessMap.needsUpdate = true;
  registerCanvasTexture(roughnessMap);

  _stonePBR = { normalMap, roughnessMap };
  return _stonePBR;
}

export interface WoodPBRMaps {
  readonly map: Texture;
  readonly bumpMap: Texture;
  readonly roughnessMap: Texture;
}

let _woodPBR: WoodPBRMaps | null = null;
/** Peta PBR kayu (albedo + bump + roughness) untuk jembatan & dermaga. */
export function makeWoodPBRMaps(): WoodPBRMaps {
  if (_woodPBR) return _woodPBR;
  const size = 128;
  const cAlbedo = document.createElement('canvas');
  const cBump = document.createElement('canvas');
  const cRough = document.createElement('canvas');
  cAlbedo.width = cAlbedo.height = size;
  cBump.width = cBump.height = size;
  cRough.width = cRough.height = size;
  const ctxA = cAlbedo.getContext('2d')!;
  const ctxB = cBump.getContext('2d')!;
  const ctxR = cRough.getContext('2d')!;

  ctxA.fillStyle = PALETTE.wood;
  ctxA.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#c8c8c8';
  ctxR.fillRect(0, 0, size, size);

  const rand = mulberry32(778899);
  for (let i = 0; i < 42; i++) {
    const y = rand() * size;
    const thickness = 1 + rand() * 3;
    const dark = rand() < 0.5;
    ctxA.fillStyle = dark ? 'rgba(92,58,28,0.35)' : 'rgba(205,152,96,0.28)';
    ctxA.fillRect(0, y, size, thickness);
    const bVal = dark ? 95 : 165;
    ctxB.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    ctxB.fillRect(0, y, size, thickness);
    const rVal = dark ? 235 : 175;
    ctxR.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    ctxR.fillRect(0, y, size, thickness);
  }

  const map = new CanvasTexture(cAlbedo);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.colorSpace = SRGBColorSpace;
  const bumpMap = new CanvasTexture(cBump);
  bumpMap.wrapS = bumpMap.wrapT = RepeatWrapping;
  const roughnessMap = new CanvasTexture(cRough);
  roughnessMap.wrapS = roughnessMap.wrapT = RepeatWrapping;

  _woodPBR = {
    map: registerCanvasTexture(map),
    bumpMap: registerCanvasTexture(bumpMap),
    roughnessMap: registerCanvasTexture(roughnessMap),
  };
  return _woodPBR;
}

/** Bayangan kontak bulat lembut untuk pion. */
export function makeBlobShadowTexture(): Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D tidak tersedia');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(30,25,15,0.85)');
  g.addColorStop(0.55, 'rgba(30,25,15,0.35)');
  g.addColorStop(1, 'rgba(30,25,15,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  return registerCanvasTexture(tex);
}