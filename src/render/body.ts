import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  LatheGeometry,
  Matrix4,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ANKLE, HIP, SHIN, THIGH } from "./legs.ts";
import { FOREARM, HANDLE_LENGTH, HEAD_LENGTH, SHOULDER_Y, UPPER_ARM } from "./racketArm.ts";
import { WAIST } from "./stance.ts";

/**
 * The player's body: one geometry for each part that moves by itself, coloured
 * by vertex, so each takes one draw call (264). Each has its joint at the origin.
 */

const SKIN = "#e0b48c";
/** Traditional whites, a touch off so the lighting still shows the shape. */
const SHIRT = "#eeede8";
const TROUSERS = "#e6e2d6";
const SHOES = "#f4f4f2";
const SOLES = "#3a3a3a";
const HAIR = "#4a3222";
const FRAME = "#b8854f";
const GRIP = "#5a3a22";

/** The top of the shirt, just above the arm pivots. */
const SHOULDER_TOP = SHOULDER_Y + 0.03;
/** Height of the chest band's middle above the belt. */
const CHEST_BAND = 0.38;

const QUARTER = Math.PI / 2;

interface Place {
  readonly at?: readonly [number, number, number];
  readonly turn?: readonly [number, number, number];
  readonly scale?: readonly [number, number, number];
}

/** Colours a shape and puts it in its place in a part: scaled, then turned, then moved. */
function piece(g: BufferGeometry, colour: string, { at, turn, scale }: Place = {}): BufferGeometry {
  g.applyMatrix4(
    new Matrix4().compose(
      new Vector3(...(at ?? [0, 0, 0])),
      new Quaternion().setFromEuler(new Euler(...(turn ?? [0, 0, 0]))),
      new Vector3(...(scale ?? [1, 1, 1])),
    ),
  );
  g.deleteAttribute("uv");
  const { r, g: green, b } = new Color(colour);
  const colours = Array.from({ length: g.getAttribute("position").count }, () => [r, green, b]);
  g.setAttribute("color", new Float32BufferAttribute(colours.flat(), 3));
  return g;
}

/** Lathe a body part from (radius, height) pairs, squashed front to back. */
function lathe(profile: readonly (readonly [number, number])[]): LatheGeometry {
  return new LatheGeometry(
    profile.map(([r, y]) => new Vector2(r, y)),
    20,
  );
}

/** A rounded limb segment hanging down from its pivot. */
const limb = (length: number, radius: number, colour: string) =>
  piece(new CapsuleGeometry(radius, length, 4, 10), colour, { at: [0, -length / 2, 0] });

/** An upper arm hanging down from its pivot, in a short sleeve with a coloured band at the hem. */
const upperArm = (trim: string) => [
  piece(new CylinderGeometry(0.058, 0.056, 0.12, 12), SHIRT, { at: [0, -0.06, 0] }),
  piece(new CylinderGeometry(0.057, 0.057, 0.022, 12), trim, { at: [0, -0.125, 0] }),
  limb(UPPER_ARM, 0.042, SKIN),
];
const shoulder = () => piece(new SphereGeometry(0.058, 14, 10), SHIRT, { at: [0, -0.01, 0] });

/** Turns a hanging limb to lie along +x, as the racket arm's do. */
const alongX = (g: BufferGeometry) => g.rotateZ(QUARTER);

/**
 * The lopsided real tennis racket head, in its own plane: y along the
 * racket, x across. The top bulges to one side.
 */
function headShape(): Shape {
  const s = new Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.075, 0.02, 0.095, 0.15, 0.065, HEAD_LENGTH);
  s.bezierCurveTo(0.03, HEAD_LENGTH + 0.015, -0.04, HEAD_LENGTH - 0.03, -0.06, 0.16);
  s.bezierCurveTo(-0.07, 0.08, -0.04, 0.02, 0, 0);
  return s;
}

/** The racket head's open wooden frame, round the outline. */
function racketFrame() {
  const points = headShape()
    .getPoints(16)
    .map((p) => new Vector3(p.x, p.y, 0));
  points.pop(); // The outline closes on its start; the curve closes itself.
  return new TubeGeometry(new CatmullRomCurve3(points, true), 80, 0.009, 6, true);
}

/** The parts that are the same for every player. */
const plainParts = () => ({
  // Hips, down to where the legs start.
  pelvis: piece(
    lathe([
      [0, -0.12],
      [0.06, -0.115],
      [0.12, -0.08],
      [0.158, -0.02],
      [0.152, 0.03],
      // Narrower under the belt, so it stays inside as the chest leans and turns.
      [0.125, 0.06],
      [0, 0.1],
    ]),
    TROUSERS,
    { scale: [1, 1, 0.68] },
  ),
  thigh: limb(THIGH, 0.066, TROUSERS),
  shin: limb(SHIN, 0.057, TROUSERS),
  foot: mergeGeometries([
    piece(new CapsuleGeometry(0.048, 0.17, 4, 10), SHOES, {
      at: [0, -0.025, 0.05],
      turn: [QUARTER, 0, 0],
      scale: [1.1, 1, 0.75],
    }),
    piece(new BoxGeometry(0.1, 0.016, 0.27), SOLES, { at: [0, -ANKLE + 0.008, 0.05] }),
  ]),
  // With hair, ears and a nose; the face is towards +z.
  head: mergeGeometries([
    piece(new SphereGeometry(0.1, 20, 16), SKIN, { scale: [0.88, 1.05, 0.98] }),
    piece(new SphereGeometry(0.106, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), HAIR, {
      at: [0, 0.012, -0.008],
      turn: [-0.55, 0, 0],
      scale: [0.93, 1.05, 1],
    }),
    ...[-1, 1].map((side) =>
      piece(new SphereGeometry(0.025, 10, 8), SKIN, {
        at: [side * 0.087, -0.005, -0.005],
        scale: [0.5, 1, 0.75],
      }),
    ),
    piece(new SphereGeometry(0.018, 10, 8), SKIN, { at: [0, -0.012, 0.096], scale: [0.8, 1.2, 1] }),
  ]),
  freeForearm: mergeGeometries([
    limb(FOREARM, 0.035, SKIN),
    piece(new SphereGeometry(0.04, 12, 10), SKIN, {
      at: [0, -FOREARM - 0.04, 0],
      scale: [0.8, 1.2, 1],
    }),
  ]),
  forearm: alongX(limb(FOREARM, 0.035, SKIN)),
  // From the hand outwards, along +x.
  racket: mergeGeometries([
    piece(new SphereGeometry(0.042, 12, 10), SKIN, { at: [0.02, 0, 0], scale: [1.2, 0.9, 1] }),
    piece(new CylinderGeometry(0.013, 0.017, HANDLE_LENGTH, 8), GRIP, {
      at: [HANDLE_LENGTH / 2, 0, 0],
      turn: [0, 0, QUARTER],
    }),
    piece(racketFrame(), FRAME, { at: [HANDLE_LENGTH, 0, 0], turn: [0, 0, -QUARTER] }),
  ]),
  /** Drawn see-through, so apart from the frame. */
  strings: new ShapeGeometry(headShape(), 12).rotateZ(-QUARTER),
});

/** The chest and shoulders, from the belt up to the neck. */
function chest(trim: string) {
  const top = SHOULDER_TOP - HIP;
  return mergeGeometries([
    piece(new CylinderGeometry(0.156, 0.156, 0.045, 20), trim, { scale: [1, 1, 0.68] }),
    piece(
      lathe([
        [0.15, 0.02],
        [0.147, 0.12],
        [0.143, 0.2],
        [0.165, 0.32],
        [0.18, 0.42],
        [0.172, top - 0.03],
        [0.13, top + 0.02],
        [0.07, top + 0.045],
        [0, top + 0.05],
      ]),
      SHIRT,
      { scale: [1, 1, 0.64] },
    ),
    // A band round the chest, so the players can be told apart from a distance.
    piece(new CylinderGeometry(0.184, 0.177, 0.07, 20), trim, {
      at: [0, CHEST_BAND, 0],
      scale: [1, 1, 0.64],
    }),
    // Collar and neck.
    piece(new TorusGeometry(0.058, 0.016, 8, 20), trim, {
      at: [0, SHOULDER_TOP + 0.1 - WAIST, 0],
      turn: [QUARTER, 0, 0],
      scale: [1, 0.8, 1],
    }),
    piece(new CylinderGeometry(0.048, 0.052, 0.14, 12), SKIN, {
      at: [0, SHOULDER_TOP + 0.14 - WAIST, 0],
    }),
  ]);
}

/** The parts with the player's own colour on. */
const trimmedParts = (trim: string) => ({
  chest: chest(trim),
  freeUpperArm: mergeGeometries([shoulder(), ...upperArm(trim)]),
  upperArm: mergeGeometries([shoulder(), ...upperArm(trim).map(alongX)]),
});

let shared: ReturnType<typeof plainParts> | null = null;

/** A player's parts. Only those with their colour on are their own; the rest are made once. */
export function bodyParts(trim: string) {
  shared ??= plainParts();
  return { ...shared, ...trimmedParts(trim) };
}
