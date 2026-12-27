/**
 * PostEffects.tsx
 *
 * Pipeline post-processing native Three.js EffectComposer:
 *  - RenderPass
 *  - UnrealBloomPass (pendaran cahaya fisik untuk lava, kristal, neon, & refleksi matahari)
 *  - Vignette ShaderPass halus untuk kedalaman sinematik
 *  - OutputPass (ACESFilmicToneMapping + sRGB color space)
 */

import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Vector2 } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { useCustomization, type ArenaSkinId } from '../customization';

const BLOOM_STRENGTH: Readonly<Record<ArenaSkinId, number>> = {
  classic: 0.22,
  forest: 0.24,
  candy: 0.2,
  space: 0.42,
  lava: 0.48,
  ice: 0.26,
};

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uOffset: { value: 1.05 },
    uDarkness: { value: 0.32 },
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
    uniform float uOffset;
    uniform float uDarkness;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec2 uv = (vUv - vec2(0.5)) * vec2(uOffset);
      float vig = clamp(1.0 - dot(uv, uv) * uDarkness, 0.0, 1.0);
      gl_FragColor = vec4(texel.rgb * mix(1.0, vig, 0.85), texel.a);
    }
  `,
};

export function PostEffects() {
  const { gl, scene, camera, size } = useThree();
  const { arenaDef } = useCustomization();

  const { composer, bloomPass } = useMemo(() => {
    const comp = new EffectComposer(gl);
    comp.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    comp.setSize(size.width, size.height);

    const renderPass = new RenderPass(scene, camera);
    const bloom = new UnrealBloomPass(
      new Vector2(size.width, size.height),
      BLOOM_STRENGTH[arenaDef.id],
      0.45,
      1.05,
    );
    const vignette = new ShaderPass(VignetteShader);
    const output = new OutputPass();

    comp.addPass(renderPass);
    comp.addPass(bloom);
    comp.addPass(vignette);
    comp.addPass(output);

    return { composer: comp, bloomPass: bloom };
  }, [gl, scene, camera]);

  useEffect(() => {
    bloomPass.strength = BLOOM_STRENGTH[arenaDef.id];
  }, [bloomPass, arenaDef.id]);

  useEffect(() => {
    composer.setSize(size.width, size.height);
    bloomPass.setSize(size.width, size.height);
  }, [composer, bloomPass, size.width, size.height]);

  useEffect(() => () => composer.dispose(), [composer]);

  useFrame(() => {
    composer.render();
  }, 1);

  return null;
}
