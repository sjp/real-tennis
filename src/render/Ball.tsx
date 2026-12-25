import { useFrame, useThree } from "@react-three/fiber";
import { memo, useRef, type RefObject } from "react";
import {
  BufferGeometry,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type BufferAttribute,
  type Mesh,
  type MeshBasicMaterial,
} from "three";
import { standardCourt as court } from "../court/standard.ts";
import { length } from "../sim/vec.ts";
import {
  ballPixels,
  ballScale,
  createTrail,
  drawnTurn,
  groundHeight,
  groundUnder,
  jumped,
  shadowOpacity,
  shadowSize,
  TRAIL_TIME,
  trailOpacity,
  type DrawnBall,
  type Ground,
} from "./ballLook.ts";
import { blobShadow } from "./blob.ts";
import { useReducedMotion } from "./media.ts";
import { world } from "./world.ts";

const COVER = [245, 240, 225] as const;
const SEAM = [70, 60, 50] as const;
/** Half the seam's width, in ball radii: much wider than a real one, so it shows. */
const SEAM_WIDTH = 0.13;

/**
 * The ball's cover, with one seam winding round it like a lawn tennis ball's.
 * ⚠ verify: the seams on a real tennis ball.
 */
function seamTexture(): DataTexture {
  const w = 64;
  const h = 32;
  const seam = Array.from({ length: 96 }, (_, i) => {
    const t = (i / 96) * 2 * Math.PI;
    return new Vector3(
      0.75 * Math.cos(t) + 0.25 * Math.cos(3 * t),
      0.75 * Math.sin(t) - 0.25 * Math.sin(3 * t),
      0.866 * Math.sin(2 * t),
    );
  });
  const data = new Uint8Array(w * h * 4);
  const p = new Vector3();
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      // Where the sphere's geometry puts this texel.
      const phi = ((i + 0.5) / w) * 2 * Math.PI;
      const theta = (1 - (j + 0.5) / h) * Math.PI;
      p.setFromSphericalCoords(1, theta, phi - Math.PI / 2);
      const near = Math.min(...seam.map((s) => s.distanceTo(p)));
      data.set([...(near < SEAM_WIDTH ? SEAM : COVER), 255], (j * w + i) * 4);
    }
  const t = new DataTexture(data, w, h);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** The cover, made once and shared. */
let cover: DataTexture | null = null;
function ballCover(): DataTexture {
  return (cover ??= seamTexture());
}

/** Points along the trail. */
const TRAIL = 12;

/** A ribbon of `TRAIL` pairs of points, fading to nothing at its end. */
function trailGeometry(): BufferGeometry {
  const colours: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < TRAIL; i++) {
    const fade = 1 - i / (TRAIL - 1);
    colours.push(1, 1, 1, fade, 1, 1, 1, fade);
    const a = i * 2;
    if (i < TRAIL - 1) index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new BufferGeometry();
  const position = new Float32BufferAttribute(new Float32Array(TRAIL * 6), 3);
  position.setUsage(DynamicDrawUsage);
  g.setAttribute("position", position);
  g.setAttribute("color", new Float32BufferAttribute(colours, 4));
  g.setIndex(index);
  return g;
}

/** The trail's ribbon, made once and shared. */
let ribbon: BufferGeometry | null = null;
function trailRibbon(): BufferGeometry {
  return (ribbon ??= trailGeometry());
}

const UP = new Vector3(0, 0, 1);

/** Turns a flat blob to lie on each ground. */
const LIE: Record<Ground, Quaternion> = (() => {
  const { edgeHeight, wallHeight, depth } = court.penthouses;
  const rise = wallHeight - edgeHeight;
  const lie = (x: number, y: number, z: number) =>
    new Quaternion().setFromUnitVectors(UP, new Vector3(x, y, z).normalize());
  return {
    floor: lie(0, 1, 0),
    side: lie(-rise, depth.side, 0),
    dedans: lie(0, depth.dedans, rise),
    grille: lie(0, depth.grille, -rise),
  };
})();

/** How far the shadow sits off the ground, clear of the lines and markings. */
const OFF = 0.008;

// Reused every frame.
const axis = new Vector3();
const turn = new Quaternion();
const along = new Vector3();
const side = new Vector3();
const view = new Vector3();
const points = new Float32Array(TRAIL * 3);

/**
 * The ball, made easier to see and judge (262): larger than life far away,
 * with a shadow on the floor or roof under it, a faint trail when it's fast,
 * and seams that turn with its spin.
 */
export const BallMesh = memo(function BallMesh({ ball }: { ball: RefObject<DrawnBall | null> }) {
  const mesh = useRef<Mesh>(null);
  const shadow = useRef<Mesh>(null);
  const trail = useRef<Mesh>(null);
  const past = useRef<ReturnType<typeof createTrail>>(null);
  const warm = useRef(false);
  const was = useRef({ time: 0, at: new Vector3() });
  const reduced = useReducedMotion();
  const camera = useThree((s) => s.camera);
  const height = useThree((s) => s.size.height);

  useFrame(() => {
    const m = mesh.current;
    const b = ball.current;
    if (!m || !b) return;
    const { position: p, state } = b;
    const radius = world.ball.radius;
    const distance = Math.max(0.1, camera.position.distanceTo(p));
    const focal = camera.projectionMatrix.elements[5];
    const scale = ballScale(ballPixels(radius, distance, height, focal));
    m.scale.setScalar(scale);

    const ground = groundUnder(court, p);
    const base = ground ? groundHeight(court, ground, p) : 0;
    // Drawn larger, it still sits on the ground, not in it.
    m.position.set(p.x, ground ? Math.max(p.y, base + radius * scale) : p.y, p.z);

    const s = shadow.current;
    if (s) {
      s.visible = ground !== null;
      if (ground) {
        const above = p.y - radius - base;
        s.position.set(p.x, base + OFF, p.z);
        s.quaternion.copy(LIE[ground]);
        s.scale.setScalar(shadowSize(above) * scale);
        (s.material as MeshBasicMaterial).opacity = shadowOpacity(above);
      }
    }

    const w = was.current;
    const dt = b.time - w.time;
    const fresh = jumped(w.at.distanceTo(p), dt);
    w.time = b.time;
    w.at.copy(p);
    const rate = length(state.spin);
    if (dt > 0 && rate > 0) {
      axis.copy(state.spin).divideScalar(rate);
      m.quaternion.premultiply(turn.setFromAxisAngle(axis, drawnTurn(rate) * dt));
    }

    const history = (past.current ??= createTrail());
    if (fresh) history.clear();
    if (fresh || dt > 0) history.add(b.time, p);
    const t = trail.current;
    if (!t) return;
    const opacity = trailOpacity(length(state.velocity));
    // Drawn once at the start, unseen, so its shader is ready before the first fast ball.
    t.visible = opacity > 0 || !warm.current;
    warm.current = true;
    if (!t.visible) return;
    (t.material as MeshBasicMaterial).opacity = opacity;
    // From the ball, so it's sorted against the net by where the ball is.
    t.position.copy(m.position);
    const position = t.geometry.getAttribute("position") as BufferAttribute;
    for (let i = 0; i < TRAIL; i++)
      history.at(b.time - (i * TRAIL_TIME) / (TRAIL - 1), points, i * 3);
    for (let i = 0; i < TRAIL; i++) {
      // Across both the flight and the view, so the ribbon faces the camera.
      const a = Math.max(0, i - 1) * 3;
      const c = Math.min(TRAIL - 1, i + 1) * 3;
      along.set(
        points[a]! - points[c]!,
        points[a + 1]! - points[c + 1]!,
        points[a + 2]! - points[c + 2]!,
      );
      const o = i * 3;
      const x = points[o]!;
      const y = points[o + 1]!;
      const z = points[o + 2]!;
      view.set(camera.position.x - x, camera.position.y - y, camera.position.z - z);
      const half = radius * scale * (1 - i / (TRAIL - 1)) * 0.9;
      side.crossVectors(along, view).normalize().multiplyScalar(half);
      position.setXYZ(i * 2, x - p.x + side.x, y - p.y + side.y, z - p.z + side.z);
      position.setXYZ(i * 2 + 1, x - p.x - side.x, y - p.y - side.y, z - p.z - side.z);
    }
    position.needsUpdate = true;
  });

  return (
    <>
      <mesh ref={mesh}>
        <sphereGeometry args={[world.ball.radius, 16, 12]} />
        {/* Lit a little from within, so its far side stands out from the walls and roof. */}
        <meshStandardMaterial
          map={ballCover()}
          emissiveMap={ballCover()}
          emissive="white"
          emissiveIntensity={0.3}
        />
      </mesh>
      <mesh ref={shadow} visible={false}>
        <planeGeometry />
        <meshBasicMaterial map={blobShadow()} transparent depthWrite={false} />
      </mesh>
      {!reduced && (
        <mesh ref={trail} geometry={trailRibbon()} frustumCulled={false}>
          <meshBasicMaterial
            color="#f5f0e1"
            vertexColors
            transparent
            depthWrite={false}
            side={DoubleSide}
            forceSinglePass
          />
        </mesh>
      )}
    </>
  );
});
