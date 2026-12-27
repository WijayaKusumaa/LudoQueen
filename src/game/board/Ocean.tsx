import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Color, ShaderMaterial, Vector3 } from 'three';
import { ARM_HALF_WIDTH, BASE_ISLAND_SIZE, HEIGHTS, ISLAND_HALF_EXTENT } from './boardCoordinates';
import { PALETTE } from '../palette';
import { useCustomization } from '../customization';

const vertex = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorldPos = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragment = /* glsl */ `
  uniform float uTime;
  uniform vec3 uShallow;
  uniform vec3 uDeep;
  uniform vec3 uFoam;
  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  varying vec3 vWorldPos;

  float sdBox(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }
  float islandDist(vec2 p) {
    float d = sdBox(p, vec2(${ISLAND_HALF_EXTENT.toFixed(2)}, ${ARM_HALF_WIDTH.toFixed(2)}));
    d = min(d, sdBox(p, vec2(${ARM_HALF_WIDTH.toFixed(2)}, ${ISLAND_HALF_EXTENT.toFixed(2)})));
    vec2 q = abs(p) - vec2(4.5);
    return min(d, sdBox(q, vec2(${(BASE_ISLAND_SIZE / 2).toFixed(2)})));
  }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  // Multi-octave procedural wave height for analytic normal perturbation
  float waveHeight(vec2 p, float t) {
    float h = 0.0;
    h += sin(p.x * 1.15 + p.y * 0.65 + t * 1.1) * 0.045;
    h += sin(p.x * -0.78 + p.y * 1.35 + t * 0.85) * 0.035;
    h += (noise(p * 1.6 + vec2(t * 0.32, -t * 0.24)) - 0.5) * 0.06;
    h += (noise(p * 3.8 + vec2(-t * 0.45, t * 0.36)) - 0.5) * 0.025;
    return h;
  }

  vec3 waveNormal(vec2 p, float t) {
    float eps = 0.08;
    float hL = waveHeight(p - vec2(eps, 0.0), t);
    float hR = waveHeight(p + vec2(eps, 0.0), t);
    float hD = waveHeight(p - vec2(0.0, eps), t);
    float hU = waveHeight(p + vec2(0.0, eps), t);
    return normalize(vec3(hL - hR, 2.0 * eps * 2.2, hD - hU));
  }

  void main() {
    vec2 p = vWorldPos.xz;
    float d = islandDist(p);

    // 1. Normal-mapped procedural waves
    vec3 N = waveNormal(p, uTime);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // 2. Depth-based Beer-Lambert refraction / water absorption
    float depth = smoothstep(-0.2, 5.5, d);
    float far = smoothstep(3.0, 34.0, length(p));
    vec3 refractCol = mix(uShallow * 1.15, uDeep, clamp(depth * 0.72 + far * 0.45, 0.0, 1.0));

    // Subtle underwater caustic shimmer near the shallow shoreline
    float shallowMask = 1.0 - smoothstep(0.0, 3.2, d);
    float caustics = pow(noise(p * 2.6 + N.xz * 2.2 + vec2(uTime * 0.35, -uTime * 0.28)), 3.0);
    refractCol += uShallow * caustics * shallowMask * 0.42;

    // 3. Schlick Fresnel reflection
    float NdotV = max(dot(N, V), 0.0);
    float F0 = 0.02;
    float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 4.2);

    // Sky reflection + gentle subsurface wave-crest glow
    vec3 R = reflect(-V, N);
    vec3 skyReflect = mix(uSkyColor * 0.88, uSkyColor * 1.25, clamp(R.y * 0.8 + 0.2, 0.0, 1.0));
    vec3 col = mix(refractCol, skyReflect, clamp(fresnel * 0.78, 0.0, 0.82));

    // Subsurface scattering on wave crests facing the sun
    float sss = pow(max(dot(V, -L + N * 0.45), 0.0), 3.0) * 0.22;
    col += uShallow * sss * (0.4 + 0.6 * shallowMask);

    // 4. Crisp solar specular glint (Blinn-Phong / GGX approximation)
    vec3 H = normalize(L + V);
    float NdotH = max(dot(N, H), 0.0);
    float specBroad = pow(NdotH, 48.0) * 0.22;
    float specSharp = pow(NdotH, 320.0) * 1.45;
    col += uSunColor * (specBroad + specSharp);

    // 5. Organic shoreline foam
    float fn = noise(p * 3.2 + vec2(uTime * 0.22, -uTime * 0.16));
    float edge1 = d - 0.14 - sin(uTime * 0.9 + fn * 6.28) * 0.04;
    float foam1 = (1.0 - smoothstep(0.0, 0.14, abs(edge1))) * (0.55 + 0.45 * fn);
    float edge2 = d - 0.42 - sin(uTime * 0.9 + fn * 6.28 - 1.2) * 0.05;
    float foam2 = (1.0 - smoothstep(0.0, 0.10, abs(edge2))) * (0.35 + 0.45 * fn) * 0.45;
    col = mix(col, uFoam, clamp((foam1 + foam2) * 0.85, 0.0, 0.9));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Permukaan laut realistis: Fresnel reflection, normal-mapped waves, & depth refraction. */
export function Ocean({ animate }: { animate: boolean }) {
  const ref = useRef<ShaderMaterial>(null);
  const { arenaDef } = useCustomization();
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uShallow: { value: new Color(PALETTE.oceanShallow) },
      uDeep: { value: new Color(PALETTE.oceanDeep) },
      uFoam: { value: new Color(PALETTE.foam) },
      uSkyColor: { value: new Color('#bce8f4') },
      uSunColor: { value: new Color('#fff3d1') },
      uSunDir: { value: new Vector3(-9, 15, 10).normalize() },
    }),
    [],
  );
  useEffect(() => {
    uniforms.uShallow.value.set(arenaDef.colors.oceanShallow);
    uniforms.uDeep.value.set(arenaDef.colors.oceanDeep);
    uniforms.uFoam.value.set(arenaDef.colors.foam);
  }, [arenaDef, uniforms]);
  useFrame((_, dt) => {
    if (animate && ref.current) {
      const u = ref.current.uniforms['uTime'];
      if (u) u.value += Math.min(dt, 0.1);
    }
  });
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, HEIGHTS.water, 0]} receiveShadow={false}>
      <planeGeometry args={[140, 140]} />
      <shaderMaterial ref={ref} uniforms={uniforms} vertexShader={vertex} fragmentShader={fragment} />
    </mesh>
  );
}
