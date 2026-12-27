/**
 * AtmosphericSky.tsx
 *
 * Kubah langit dengan shader Atmospheric Scattering (Rayleigh & Mie) + fog eksponensial
 * yang menyesuaikan palet tiap arena.
 */

import { useEffect, useMemo, useRef } from 'react';
import { BackSide, Color, ShaderMaterial, Vector3 } from 'three';
import { useCustomization, type ArenaSkinId } from '../customization';

interface SkyTheme {
  readonly zenith: string;
  readonly horizon: string;
  readonly sunGlow: string;
  readonly fog: string;
  readonly fogDensity: number;
  readonly mieStrength: number;
}

const SKY_THEMES: Readonly<Record<ArenaSkinId, SkyTheme>> = {
  classic: {
    zenith: '#2589c8',
    horizon: '#cdeef5',
    sunGlow: '#fff2cc',
    fog: '#b8e8ef',
    fogDensity: 0.0085,
    mieStrength: 0.65,
  },
  forest: {
    zenith: '#3b8d63',
    horizon: '#d8f3b2',
    sunGlow: '#fef08a',
    fog: '#c4eba4',
    fogDensity: 0.0095,
    mieStrength: 0.72,
  },
  candy: {
    zenith: '#e879a8',
    horizon: '#fde2f3',
    sunGlow: '#fff5f8',
    fog: '#f9cfe8',
    fogDensity: 0.0085,
    mieStrength: 0.55,
  },
  space: {
    zenith: '#05041a',
    horizon: '#1e1b4b',
    sunGlow: '#818cf8',
    fog: '#0d0b29',
    fogDensity: 0.006,
    mieStrength: 0.35,
  },
  lava: {
    zenith: '#2c0f0c',
    horizon: '#9a3412',
    sunGlow: '#fb923c',
    fog: '#451a12',
    fogDensity: 0.011,
    mieStrength: 0.85,
  },
  ice: {
    zenith: '#5ca8dc',
    horizon: '#e6f6fe',
    sunGlow: '#ffffff',
    fog: '#d9effb',
    fogDensity: 0.009,
    mieStrength: 0.58,
  },
};

const vertex = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunGlow;
  uniform vec3 uSunDir;
  uniform float uMie;
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = clamp(dir.y, 0.0, 1.0);

    // Rayleigh vertical gradient: padat di horizon, jernih di zenith
    float rayleigh = pow(1.0 - elev, 2.2);
    vec3 col = mix(uZenith, uHorizon, rayleigh);

    // Mie forward scattering (halo matahari & pendaran horizon)
    float cosTheta = max(dot(dir, normalize(uSunDir)), 0.0);
    float mieHalo = pow(cosTheta, 6.0) * 0.42 * uMie;
    float sunDisc = pow(cosTheta, 96.0) * 0.9 * uMie;
    col += uSunGlow * (mieHalo + sunDisc);

    // Redup lembut di bawah garis horizon agar menyatu dengan tepi laut/medan
    float below = smoothstep(0.0, -0.15, dir.y);
    col = mix(col, uHorizon * 0.72, below);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function AtmosphericSky() {
  const { arenaDef } = useCustomization();
  const theme = SKY_THEMES[arenaDef.id];
  const matRef = useRef<ShaderMaterial>(null);

  const uniforms = useMemo(
    () => ({
      uZenith: { value: new Color(theme.zenith) },
      uHorizon: { value: new Color(theme.horizon) },
      uSunGlow: { value: new Color(theme.sunGlow) },
      uSunDir: { value: new Vector3(-9, 15, 10).normalize() },
      uMie: { value: theme.mieStrength },
    }),
    [],
  );

  useEffect(() => {
    uniforms.uZenith.value.set(theme.zenith);
    uniforms.uHorizon.value.set(theme.horizon);
    uniforms.uSunGlow.value.set(theme.sunGlow);
    uniforms.uMie.value = theme.mieStrength;
  }, [theme, uniforms]);

  return (
    <>
      <fogExp2 attach="fog" args={[theme.fog, theme.fogDensity]} />
      <mesh frustumCulled={false} renderOrder={-10}>
        <sphereGeometry args={[95, 32, 20]} />
        <shaderMaterial
          ref={matRef}
          uniforms={uniforms}
          vertexShader={vertex}
          fragmentShader={fragment}
          side={BackSide}
          depthWrite={false}
        />
      </mesh>
    </>
  );
}
