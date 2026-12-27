import { useMemo } from 'react';
import { Color, Float32BufferAttribute, IcosahedronGeometry, type BufferGeometry } from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { PLAYER_ORDER } from './boardLayout';
import { PALETTE } from '../palette';
import { makeWoodPBRMaps } from './boardTextures';

/** Kerikil & karang pesisir prosedural di perairan dangkal; tidak menutupi papan. */
const ROCKS: readonly (readonly [number, number, number, number])[] = [
  [-7.9, -5.9, 0.3, 1.1],
  [6.2, -7.85, 0.24, 2.3],
  [7.95, 6.1, 0.34, 3.7],
  [-6.1, 7.9, 0.26, 4.9],
  [-8.3, 5.2, 0.22, 0.7],
  [8.4, -5.4, 0.25, 5.5],
];

/** Geometri batu karang prosedural dengan vertex displacement & gradasi warna. */
function buildProceduralRockGeo(seed: number): BufferGeometry {
  const geo = new IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const lowCol = new Color('#6d675b');
  const highCol = new Color('#afa696');
  const tmp = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const n1 = Math.sin(x * 3.1 + seed) * Math.cos(z * 2.7 - seed * 0.5);
    const n2 = Math.sin(y * 5.2 + x * 4.1 + seed * 1.3) * 0.14;
    const disp = 1 + n1 * 0.2 + n2;

    const ny = y < -0.2 ? y * 0.65 : y * disp;
    pos.setXYZ(i, x * disp, ny, z * disp);

    const hNorm = Math.min(Math.max((ny + 0.5) / 1.3, 0), 1);
    tmp.copy(lowCol).lerp(highCol, hNorm);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Titik jembatan kayu (satu per base), diputar 90 derajat searah jarum jam per warna. */
const BRIDGE_BASE: readonly [number, number] = [-6, -1.78];

function Bridge({ quarterTurns, plankGeo }: { quarterTurns: number; plankGeo: BufferGeometry }) {
  const wood = useMemo(() => makeWoodPBRMaps(), []);
  const [x0, z0] = BRIDGE_BASE;
  let x = x0;
  let z = z0;
  for (let i = 0; i < quarterTurns; i++) {
    const nx = -z;
    z = x;
    x = nx;
  }
  const planks = [-0.3, -0.1, 0.1, 0.3];
  return (
    <group position={[x, 0, z]} rotation={[0, -quarterTurns * (Math.PI / 2), 0]}>
      {planks.map((pz, idx) => (
        <mesh
          key={pz}
          geometry={plankGeo}
          position={[0, 0.02 + (idx === 1 || idx === 2 ? 0.008 : 0), pz]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial
            map={wood.map}
            bumpMap={wood.bumpMap}
            bumpScale={0.015}
            roughnessMap={wood.roughnessMap}
            roughness={0.85}
          />
        </mesh>
      ))}
      {[-0.43, 0.43].map((px) => (
        <group key={px}>
          <mesh position={[px, 0.02, 0]} castShadow receiveShadow>
            <boxGeometry args={[0.07, 0.09, 0.82]} />
            <meshStandardMaterial
              color={PALETTE.woodDark}
              bumpMap={wood.bumpMap}
              bumpScale={0.02}
              roughness={0.9}
            />
          </mesh>
          {[-0.36, 0.36].map((pz) => (
            <mesh key={pz} position={[px, 0.08, pz]} castShadow>
              <cylinderGeometry args={[0.042, 0.048, 0.14, 8]} />
              <meshStandardMaterial color={PALETTE.woodDark} roughness={0.9} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

/** Detail lingkungan prosedural: jembatan kayu bertekstur PBR dan batu karang pahatan. */
export function IslandDetails() {
  const rockGeos = useMemo(() => ROCKS.map(([, , , seed]) => buildProceduralRockGeo(seed)), []);
  const plankGeo = useMemo(() => new RoundedBoxGeometry(0.95, 0.07, 0.17, 2, 0.018), []);

  return (
    <group>
      {PLAYER_ORDER.map((c, i) => (
        <Bridge key={c} quarterTurns={i} plankGeo={plankGeo} />
      ))}
      {ROCKS.map(([x, z, s], idx) => (
        <mesh
          key={`${x},${z}`}
          geometry={rockGeos[idx]}
          position={[x, -0.4 + s * 0.38, z]}
          scale={[s, s * 0.72, s * 0.92]}
          rotation={[0, idx * 1.1, 0]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial vertexColors roughness={0.92} flatShading />
        </mesh>
      ))}
    </group>
  );
}
