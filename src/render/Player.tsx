import { useFrame } from "@react-three/fiber";
import { memo, useEffect, useMemo, useRef } from "react";
import {
  DoubleSide,
  MeshStandardMaterial,
  type Group,
  type Mesh,
  type MeshBasicMaterial,
} from "three";
import type { Athlete, AutoSoon } from "../game/player.ts";
import { standardPlayer } from "../player/movement.ts";
import type { Vec3 } from "../sim/vec.ts";
import { blobShadow } from "./blob.ts";
import { bodyParts } from "./body.ts";
import { FADE, FADED, fadeOpacity, nextFade } from "./fade.ts";
import { drawFigure, elsewhere, type Figure } from "./figure.ts";
import { HIP, legPose, SHIN, THIGH } from "./legs.ts";
import { useReducedMotion } from "./media.ts";
import {
  FOREARM,
  HANDLE_LENGTH,
  REST,
  SHOULDER_WIDTH,
  SHOULDER_Y,
  UPPER_ARM,
} from "./racketArm.ts";
import { chestTurn, HEAD_Y, hipTurn, velocityIn, WAIST } from "./stance.ts";

const DEG = Math.PI / 180;

const STRINGS = "#f6f1e0";
const STRINGS_OPACITY = 0.35;
const TRIM = "#2f64a8";

const HIP_WIDTH = 0.095;
/** How much wider than the hips each foot stands, for a ready stance. */
const FOOT_OUT = 0.08;
/** Steps per metre run, how far each foot travels, and how high it lifts. */
const STEPS_PER_METRE = 1.4;
const STRIDE = 0.3;
const LIFT = 0.12;
/** How far the free arm is held out from the side, and its swing when running. */
const FREE_ARM_OUT = 25 * DEG;
const ARM_SWING = 35 * DEG;

/** Each player has their own, so one can fade without the other. */
const playerMaterials = () => ({
  body: new MeshStandardMaterial({ vertexColors: true, roughness: 0.75 }),
  strings: new MeshStandardMaterial({
    color: STRINGS,
    transparent: true,
    opacity: STRINGS_OPACITY,
    side: DoubleSide,
    // Flat, so there's no far side to draw first in a second call.
    forceSinglePass: true,
    depthWrite: false,
  }),
});

/** Draws the figure see-through, or solid at 1. */
function fadeTo({ body, strings }: ReturnType<typeof playerMaterials>, opacity: number) {
  const see = opacity < 1;
  // A different shader, so only changed when it must be.
  if (body.transparent !== see) body.needsUpdate = true;
  body.transparent = see;
  body.opacity = opacity;
  strings.opacity = STRINGS_OPACITY * opacity;
}

/** What the figure is drawn from, read every frame. */
export type PlayerView = () => {
  readonly athlete: Athlete;
  readonly time: number;
  /** The auto-hit coming, to draw its backswing. */
  readonly soon?: AutoSoon | null;
  /** The ball, for the head to watch. */
  readonly ball?: Vec3 | null;
};

export const Player = memo(function Player({
  view,
  trim = TRIM,
}: {
  view: PlayerView;
  trim?: string;
}) {
  const body = useRef<Group>(null);
  /** Everything but the shadow, lowered by bending the knees. */
  const figure = useRef<Group>(null);
  const hips = useRef<Mesh>(null);
  /** Everything above the belt but the racket arm, which joins it at the shoulder. */
  const chest = useRef<Mesh>(null);
  const head = useRef<Mesh>(null);
  const shadow = useRef<MeshBasicMaterial>(null);
  const arm = useRef<Mesh>(null);
  const elbow = useRef<Mesh>(null);
  const drawn = useRef<Figure>(null);
  // Fades in at first too, which gets the fade's shaders ready before play.
  const fade = useRef(FADE);
  const reduced = useReducedMotion();
  const free = useRef<Mesh>(null);
  const freeElbow = useRef<Mesh>(null);
  const wrist = useRef<Mesh>(null);
  const thighs = useRef<(Mesh | null)[]>([]);
  const shins = useRef<(Mesh | null)[]>([]);
  const feet = useRef<(Mesh | null)[]>([]);
  const stride = useRef({ phase: 0, last: 0 });
  const { runSpeed } = standardPlayer;

  const m = useMemo(() => playerMaterials(), []);
  const parts = useMemo(() => bodyParts(trim), [trim]);
  useEffect(
    () => () => {
      for (const material of Object.values(m)) material.dispose();
    },
    [m],
  );
  // Only frees the graphics memory: a part another player still draws is sent again.
  useEffect(
    () => () => {
      for (const part of Object.values(parts)) part.dispose();
    },
    [parts],
  );

  useFrame((_, delta) => {
    const { athlete: s, time, soon, ball } = view();
    if (!body.current || !figure.current || !arm.current) return;
    const gone = drawn.current !== null && elsewhere(drawn.current, s, time);
    // With reduced motion, it cuts to the new place (213).
    fade.current = reduced ? FADED : nextFade(fade.current, gone, delta);
    const opacity = fadeOpacity(fade.current);
    fadeTo(m, opacity);
    if (shadow.current) shadow.current.opacity = opacity;
    // Still fading out where they were.
    if (gone && fade.current < FADE) return;
    body.current.position.set(s.motion.position.x, 0, s.motion.position.z);
    body.current.rotation.y = s.end === "service" ? 0 : Math.PI;
    const now = (drawn.current = drawFigure(drawn.current, s, time, soon, ball));
    const { pose } = now.arm;
    arm.current.position.copy(pose.shoulder);
    arm.current.quaternion.copy(pose.arm);
    elbow.current?.rotation.set(0, 0, pose.elbow);
    wrist.current?.rotation.set(0, 0, pose.wrist);
    figure.current.position.y = -pose.crouch;
    chest.current?.quaternion.copy(chestTurn(pose.turn, pose.tilt));
    head.current?.rotation.set(-now.look.pitch, now.look.yaw, 0, "YXZ");
    const turned = hipTurn(now.stance, pose.turn);
    if (hips.current) hips.current.rotation.y = turned;

    // The feet step along the direction of travel, in the hips' own frame.
    const st = stride.current;
    const dt = Math.max(0, Math.min(0.1, time - st.last));
    st.last = time;
    const { x: vx, z: vz } = velocityIn(s);
    const speed = Math.hypot(vx, vz);
    st.phase += speed * dt * STEPS_PER_METRE * Math.PI;
    const run = Math.min(1, speed / runSpeed);
    const way = Math.atan2(vx, vz) - turned;
    const dx = Math.sin(way);
    const dz = Math.cos(way);
    for (let i = 0; i < 2; i++) {
      const phase = st.phase + i * Math.PI;
      const step = Math.sin(phase) * STRIDE * run;
      const lift = Math.max(0, Math.cos(phase)) * LIFT * run;
      const side = (i === 0 ? -1 : 1) * FOOT_OUT + dx * step;
      const leg = legPose(dz * step, side, lift + pose.crouch);
      thighs.current[i]?.rotation.set(-leg.thigh, 0, leg.out, "ZXY");
      shins.current[i]?.rotation.set(leg.knee, 0, 0);
      feet.current[i]?.rotation.set(leg.thigh - leg.knee, 0, 0);
    }
    if (free.current && freeElbow.current) {
      // Held a little out from the side for balance, swinging against the legs.
      free.current.rotation.set(Math.sin(st.phase) * ARM_SWING * run, 0, FREE_ARM_OUT, "ZXY");
      freeElbow.current.rotation.set(-0.35 - 0.9 * run, 0, 0);
    }
  });

  return (
    <group ref={body}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]} renderOrder={1}>
        <planeGeometry args={[0.95, 0.95]} />
        <meshBasicMaterial ref={shadow} map={blobShadow()} transparent depthWrite={false} />
      </mesh>
      <group ref={figure}>
        <mesh ref={hips} geometry={parts.pelvis} material={m.body} position={[0, HIP, 0]}>
          {/* Legs, from the hips: thigh, shin and shoe. */}
          {[-HIP_WIDTH, HIP_WIDTH].map((x, i) => (
            <mesh
              key={x}
              ref={(part) => {
                thighs.current[i] = part;
              }}
              geometry={parts.thigh}
              material={m.body}
              position={[x, 0, 0]}
            >
              <mesh
                ref={(part) => {
                  shins.current[i] = part;
                }}
                geometry={parts.shin}
                material={m.body}
                position={[0, -THIGH, 0]}
              >
                <mesh
                  ref={(part) => {
                    feet.current[i] = part;
                  }}
                  geometry={parts.foot}
                  material={m.body}
                  position={[0, -SHIN, 0]}
                />
              </mesh>
            </mesh>
          ))}
        </mesh>
        <mesh ref={chest} geometry={parts.chest} material={m.body} position={[0, WAIST, 0]}>
          <mesh
            ref={head}
            geometry={parts.head}
            material={m.body}
            position={[0, HEAD_Y - WAIST, 0]}
          />
          {/* The free arm, hanging from the other shoulder. */}
          <mesh
            ref={free}
            geometry={parts.freeUpperArm}
            material={m.body}
            position={[SHOULDER_WIDTH, SHOULDER_Y - WAIST, 0]}
          >
            <mesh
              ref={freeElbow}
              geometry={parts.freeForearm}
              material={m.body}
              position={[0, -UPPER_ARM, 0]}
            />
          </mesh>
        </mesh>
        {/* Racket arm: shoulder, elbow and wrist, each part along +x from its joint. */}
        <mesh ref={arm} geometry={parts.upperArm} material={m.body} position={REST.shoulder}>
          <mesh ref={elbow} geometry={parts.forearm} material={m.body} position={[UPPER_ARM, 0, 0]}>
            <mesh ref={wrist} geometry={parts.racket} material={m.body} position={[FOREARM, 0, 0]}>
              <mesh
                geometry={parts.strings}
                material={m.strings}
                position={[HANDLE_LENGTH, 0, 0]}
              />
            </mesh>
          </mesh>
        </mesh>
      </group>
    </group>
  );
});
