import { ContactShadows, Environment, Lightformer } from '@react-three/drei';
import { ArenaScenery, ARENA_LIGHT } from './ArenaScenery';
import { AtmosphericSky } from './AtmosphericSky';
import { PostEffects } from './PostEffects';
import { AmbientGpuParticles } from '../animation/GpuParticles';
import { useCustomization } from '../customization';
import { BoardTiles } from './BoardTiles';
import { CenterDestination } from './CenterDestination';
import { CrossIsland, HomeBases } from './HomeBases';
import { IslandDetails } from './IslandDetails';
import { Ocean } from './Ocean';
import { SafeZones } from './SafeZones';
import { GameCamera } from '../camera/GameCamera';
import { GameLayer } from '../GameLayer';

export interface BoardSceneProps {
  resetToken: number;
  animate: boolean;
}

/** Seluruh isi dunia 3D: cahaya, laut, pulau, papan, pion game, kamera. */
export function BoardScene({ resetToken, animate }: BoardSceneProps) {
  const { arenaDef } = useCustomization();
  const L = ARENA_LIGHT[arenaDef.id];
  return (
    <>
      <hemisphereLight key={arenaDef.id} args={[L.sky, L.ground, L.hemiI]} />
      <directionalLight
        color={L.sun}
        intensity={L.sunI}
        position={[-9, 15, 10]}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-11}
        shadow-camera-right={11}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
        shadow-radius={3}
      />
      <Environment resolution={128} environmentIntensity={0.55}>
        <Lightformer form="circle" intensity={3.2} color={L.sun} position={[-9, 14, 10]} scale={[7, 7, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={1.1} color={L.sky} position={[0, 12, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[20, 20, 1]} />
        <Lightformer form="rect" intensity={0.95} color={L.ground} position={[10, 4, -8]} scale={[12, 5, 1]} target={[0, 0, 0]} />
      </Environment>

      <ContactShadows
        position={[0, 0.01, 0]}
        opacity={0.35}
        scale={22}
        blur={1.8}
        far={3.5}
        frames={1}
      />

      <Ocean animate={animate} />
      <AtmosphericSky />
      <CrossIsland />
      <HomeBases />
      <BoardTiles />
      <SafeZones />
      <CenterDestination />
      <IslandDetails />
      <ArenaScenery animate={animate} />
      <AmbientGpuParticles animate={animate} />

      {/* Game pieces and dice — driven by engine state + animation queue */}
      <GameLayer animate={animate} />

      <GameCamera resetToken={resetToken} />
      <PostEffects />
    </>
  );
}
