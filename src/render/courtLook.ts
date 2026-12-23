import {
  collisionGeometry,
  netHeightAt,
  type CollisionPolygon,
  type SurfaceId,
} from "../court/collision.ts";
import type { CourtDefinition, Vec3 } from "../court/types.ts";

// How the court is drawn so its shape can be read (263). None of it touches the physics.

/** A flat convex polygon, and its colour, which may vary across it. */
export interface Painted {
  readonly vertices: readonly Vec3[];
  readonly normal: Vec3;
  readonly colour: string;
  /** How bright it is at a point, 0–1. 1 everywhere if left out. */
  readonly shade?: (p: Vec3) => number;
}

/** Black walls, but no two that meet the same black. The end walls, behind the ball, are darkest. */
const MAIN = "#1f1f20";
const SIDE = "#2a2a2c";
const END = "#151517";
/** Above the Out of Court line. */
const ABOVE_MAIN = "#353538";
const ABOVE_SIDE = "#404043";
const ABOVE_END = "#2b2b2e";
/** The Tambour's angled face stands out most: it's the one that turns the ball. */
const TAMBOUR_ANGLED = "#47474b";
const TAMBOUR_FLAT = "#323235";
const JOUE = "#38383b";

const LINE = "#d9d5c3";
const CORD = "#f2f2f2";
const RECESS = "#2a211a";
const RECESS_FLOOR = "#3a2d23";
const GRILLE = "#26415e";
const CROWN = "#f0c65a";

/** The colour of a wall, or of the wall above it. */
export function wallColour(surface: SurfaceId, normal: Vec3): string {
  const out = surface === "outOfCourt";
  if (surface === "tambour") return Math.abs(normal.x) === 1 ? TAMBOUR_FLAT : TAMBOUR_ANGLED;
  if (surface.startsWith("joue:")) return JOUE;
  if (normal.x > 0) return out ? ABOVE_MAIN : MAIN;
  if (normal.x < 0) return out ? ABOVE_SIDE : SIDE;
  return out ? ABOVE_END : END;
}

/** How bright a wall is right in a corner. */
const CORNER = 0.45;
/** How far out of a corner it's darker, in metres. */
const REACH = 1.8;

/**
 * How bright the walls are at `p`: darker towards the corners. Below the
 * penthouses the corners are nearer in; that fades out up to the roofs' edge,
 * so there's no step in the Main Wall.
 */
export function cornerShade(court: CourtDefinition, normal: Vec3, p: Vec3): number {
  const { depth, edgeHeight } = court.penthouses;
  const hw = court.floor.width / 2;
  const hl = court.floor.length / 2;
  const below = p.y <= edgeHeight;
  const to =
    normal.x !== 0
      ? Math.min(p.z + hl + (below ? 0 : depth.dedans), hl + (below ? 0 : depth.grille) - p.z)
      : Math.min(p.x + hw, hw + (below ? 0 : depth.side) - p.x);
  const near = 1 - Math.max(0, Math.min(1, to / REACH));
  return 1 - (1 - CORNER) * near * (below ? 1 - p.y / edgeHeight : 1);
}

/** Cuts a convex polygon in two where `axis` is `at`. */
function cut(vs: readonly Vec3[], axis: "x" | "z", at: number): Vec3[][] {
  const low: Vec3[] = [];
  const high: Vec3[] = [];
  vs.forEach((a, i) => {
    const b = vs[(i + 1) % vs.length]!;
    if (a[axis] <= at) low.push(a);
    if (a[axis] >= at) high.push(a);
    if ((a[axis] - at) * (b[axis] - at) < 0) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      const m = {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        [axis]: at,
      };
      low.push(m);
      high.push(m);
    }
  });
  return [low, high].filter((p) => p.length > 2);
}

/** The walls, cut where the shading starts, as it's drawn from corner to corner of each piece. */
function walls(court: CourtDefinition, polys: readonly CollisionPolygon[]): Painted[] {
  const { depth } = court.penthouses;
  const hw = court.floor.width / 2;
  const hl = court.floor.length / 2;
  return polys.flatMap(({ surface, vertices, normal }) => {
    const colour = wallColour(surface, normal);
    // The Tambour, joues and flat tops stand clear of the corners.
    if (surface === "tambour" || surface.startsWith("joue:") || normal.y !== 0)
      return [{ vertices, normal, colour }];
    const axis = normal.x !== 0 ? "z" : "x";
    const ends =
      axis === "z" ? [-hl - depth.dedans, -hl, hl, hl + depth.grille] : [-hw, hw, hw + depth.side];
    let pieces: (readonly Vec3[])[] = [vertices];
    for (const e of ends)
      for (const at of [e - REACH, e + REACH]) pieces = pieces.flatMap((p) => cut(p, axis, at));
    const shade = (p: Vec3) => cornerShade(court, normal, p);
    return pieces.map((p) => ({ vertices: p, normal, colour, shade }));
  });
}

/** How far lines sit off their walls. */
const OFF = 0.006;

/** The Out of Court line's width. */
const LINE_WIDTH = 0.06;

/**
 * The Out of Court line, along every wall and round the Tambour. Touching it is
 * out, so it starts where the wall the ball may touch ends, and goes up.
 */
export function outOfCourtLine(polys: readonly CollisionPolygon[]): Painted[] {
  const key = (v: Vec3) => `${String(v.x)},${String(v.y)},${String(v.z)}`;
  const edges = (p: CollisionPolygon) =>
    p.vertices.map((a, i) => {
      const b = p.vertices[(i + 1) % p.vertices.length]!;
      return { a, b, id: [key(a), key(b)].toSorted().join(" ") };
    });
  const out = new Set(
    polys.filter((p) => p.surface === "outOfCourt").flatMap((p) => edges(p).map((e) => e.id)),
  );
  return polys
    .filter((p) => p.surface !== "outOfCourt")
    .flatMap((p) =>
      edges(p)
        .filter((e) => out.has(e.id))
        .map(({ a, b }) => {
          const n = p.normal;
          const at = (v: Vec3, up: number) => ({
            x: v.x + n.x * OFF,
            y: v.y + up,
            z: v.z + n.z * OFF,
          });
          return {
            vertices: [at(a, 0), at(b, 0), at(b, LINE_WIDTH), at(a, LINE_WIDTH)],
            normal: n,
            colour: LINE,
          };
        }),
    );
}

const NET_STEPS = 32;

/** The net in strips that follow its sag: down to the floor, or only the top `height` of it. */
export function netStrips(court: CourtDefinition, z: number, height?: number) {
  const hw = court.floor.width / 2;
  const x = (i: number) => -hw + (2 * hw * i) / NET_STEPS;
  return Array.from({ length: NET_STEPS }, (_, i) => {
    const [x0, x1] = [x(i), x(i + 1)];
    const [y0, y1] = [netHeightAt(court, x0), netHeightAt(court, x1)];
    const low = (y: number) => (height === undefined ? 0 : y - height);
    return {
      vertices: [
        { x: x0, y: low(y0), z },
        { x: x1, y: low(y1), z },
        { x: x1, y: y1, z },
        { x: x0, y: y0, z },
      ],
      normal: { x: 0, y: 0, z: z < 0 ? -1 : 1 },
    };
  });
}

/** The band along the top of the net. */
const CORD_HEIGHT = 0.06;

/** Something behind the Dedans and the galleries to see through their netting. */
function recesses(court: CourtDefinition): Painted[] {
  const { depth, wallHeight: top } = court.penthouses;
  const hw = court.floor.width / 2;
  const hl = court.floor.length / 2;
  const x = hw + depth.side;
  const z = -hl - depth.dedans;
  return [
    {
      vertices: [
        { x, y: 0, z: -hl },
        { x, y: 0, z: hl },
        { x, y: top, z: hl },
        { x, y: top, z: -hl },
      ],
      normal: { x: -1, y: 0, z: 0 },
      colour: RECESS,
    },
    {
      vertices: [
        { x: hw, y: 0, z: -hl },
        { x: hw, y: 0, z: hl },
        { x, y: 0, z: hl },
        { x, y: 0, z: -hl },
      ],
      normal: { x: 0, y: 1, z: 0 },
      colour: RECESS_FLOOR,
    },
    {
      // No floor to this one: the camera looks over it from behind.
      vertices: [
        { x: -hw, y: 0, z },
        { x: hw, y: 0, z },
        { x: hw, y: top, z },
        { x: -hw, y: top, z },
      ],
      normal: { x: 0, y: 0, z: 1 },
      colour: RECESS,
    },
  ];
}

/** The crown's convex pieces, across and up from its middle, in halves of the Grille. */
const CROWN_SHAPE: readonly (readonly (readonly [number, number])[])[] = [
  [
    [-0.6, -0.55],
    [0.6, -0.55],
    [0.6, -0.3],
    [-0.6, -0.3],
  ],
  [
    [-0.6, -0.2],
    [0, -0.2],
    [-0.72, 0.45],
  ],
  [
    [-0.4, -0.2],
    [0.4, -0.2],
    [0, 0.65],
  ],
  [
    [0, -0.2],
    [0.6, -0.2],
    [0.72, 0.45],
  ],
];

/** The back of the Grille, with its crown. */
export function grille(court: CourtDefinition): Painted[] {
  const o = court.openings.find((o) => o.id === "grille")!;
  const { u0, u1, y0, y1 } = o.rect;
  const [hu, hy] = [(u1 - u0) / 2, (y1 - y0) / 2];
  // Just behind where the ball enters, clear of a teaching highlight there.
  const z = court.floor.length / 2 + o.depth;
  const normal = { x: 0, y: 0, z: -1 };
  const at = (behind: number) => (p: readonly [number, number]) => ({
    x: u0 + hu * (1 + p[0]),
    y: y0 + hy * (1 + p[1]),
    z: z + behind,
  });
  const board = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const;
  return [
    { vertices: board.map(at(0.03)), normal, colour: GRILLE },
    ...CROWN_SHAPE.map((s) => ({ vertices: s.map(at(0.015)), normal, colour: CROWN })),
  ];
}

const isWall = (s: SurfaceId) =>
  s === "outOfCourt" || s === "tambour" || s.startsWith("joue:") || /wall/i.test(s);

/** Everything drawn in its own colours, not lit: the walls and what's marked on them. */
export function painted(court: CourtDefinition): Painted[] {
  // Not the ceiling: it would hide the court from the debug camera.
  const polys = collisionGeometry(court).filter(
    (p) => p.kind === "polygon" && isWall(p.surface) && p.normal.y >= 0,
  ) as CollisionPolygon[];
  return [
    ...walls(court, polys),
    ...outOfCourtLine(polys),
    ...recesses(court),
    ...grille(court),
    ...[-0.012, 0.012].flatMap((z) =>
      netStrips(court, z, CORD_HEIGHT).map((s) => ({ ...s, colour: CORD })),
    ),
  ];
}
