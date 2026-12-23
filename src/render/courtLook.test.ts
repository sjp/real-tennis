import { Color, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  collisionGeometry,
  netHeightAt,
  type CollisionPolygon,
  type SurfaceId,
} from "../court/collision.ts";
import { standardCourt as court } from "../court/standard.ts";
import type { CourtDefinition, Vec3 } from "../court/types.ts";
import {
  cornerShade,
  grille,
  netStrips,
  outOfCourtLine,
  painted,
  wallColour,
  type Painted,
} from "./courtLook.ts";

const hw = court.floor.width / 2;
const hl = court.floor.length / 2;
const { depth, edgeHeight } = court.penthouses;
const polygons = (c: CourtDefinition) =>
  collisionGeometry(c).filter((p): p is CollisionPolygon => p.kind === "polygon");

const MAIN: Vec3 = { x: 1, y: 0, z: 0 };
const SIDE: Vec3 = { x: -1, y: 0, z: 0 };
const DEDANS: Vec3 = { x: 0, y: 0, z: 1 };
const GRILLE: Vec3 = { x: 0, y: 0, z: -1 };

describe("the Out of Court line", () => {
  // Heights that differ, so that each wall's line must follow its own.
  const uneven: CourtDefinition = {
    ...court,
    outOfCourtHeight: { main: 5, service: 6, dedans: 7, grille: 8 },
  };
  const strips = outOfCourtLine(polygons(uneven));
  const facing = (n: Vec3) => strips.filter((s) => s.normal.x === n.x && s.normal.z === n.z);
  const bottom = (s: Painted) => Math.min(...s.vertices.map((v) => v.y));
  const span = (ss: Painted[], k: "x" | "z") => {
    const all = ss.flatMap((s) => s.vertices.map((v) => v[k]));
    return [Math.min(...all), Math.max(...all)];
  };

  it("starts at the height where the rules call each wall out, and goes up", () => {
    for (const [n, y] of [
      [MAIN, 5],
      [SIDE, 6],
      [GRILLE, 8],
    ] as const) {
      expect(facing(n).length).toBeGreaterThan(0);
      for (const s of facing(n)) expect(bottom(s)).toBe(y);
    }
    // The Dedans end, and the end of the Tambour, which is as high as the Main Wall's.
    expect(
      facing(DEDANS)
        .map(bottom)
        .toSorted((a, b) => a - b),
    ).toEqual([5, 7]);
    for (const s of strips) {
      const top = Math.max(...s.vertices.map((v) => v.y));
      expect(top - bottom(s)).toBeCloseTo(0.06);
    }
  });

  it("runs the whole length of every wall, and round the Tambour", () => {
    const along = [-hl - depth.dedans, hl + depth.grille];
    const across = [-hw, hw + depth.side];
    for (const [n, k, ends] of [
      [MAIN, "z", along],
      [SIDE, "z", along],
      [GRILLE, "x", across],
      [DEDANS, "x", across],
    ] as const)
      span(facing(n), k).forEach((v, i) => {
        expect(v).toBeCloseTo(ends[i]!, 1);
      });
    // Its angled face, the one beside the Main Wall, and its end.
    const front = -hw + court.tambour.projection;
    expect(strips.filter((s) => s.vertices.some((v) => Math.abs(v.x - front) < 0.02))).toHaveLength(
      3,
    );
  });
});

describe("the walls", () => {
  /** As shown on screen, 0–255. */
  const shown = (surface: SurfaceId, normal: Vec3, at: Vec3) =>
    new Color(wallColour(surface, normal))
      .multiplyScalar(surface === "tambour" ? 1 : cornerShade(court, normal, at))
      .convertLinearToSRGB().r * 255;

  it("are different blacks where they meet, at every corner and height", () => {
    const [x1, z0, z1] = [hw + depth.side, -hl - depth.dedans, hl + depth.grille];
    const top = court.outOfCourtHeight.main;
    const corners: [SurfaceId, Vec3, SurfaceId, Vec3, Vec3][] = [
      ["mainWall", MAIN, "dedansWall", DEDANS, { x: -hw, y: 0.5, z: -hl }],
      ["sideWall", SIDE, "dedansWall", DEDANS, { x: hw, y: 0.5, z: -hl }],
      ["sideWall", SIDE, "grilleWall", GRILLE, { x: hw, y: 0.5, z: hl }],
    ];
    for (const [x, z, wall, n] of [
      [-hw, z0, "highBackWall:dedans", DEDANS],
      [x1, z0, "highBackWall:dedans", DEDANS],
      [-hw, z1, "highBackWall:grille", GRILLE],
      [x1, z1, "highBackWall:grille", GRILLE],
    ] as const) {
      const [long, m] = x < 0 ? (["mainWall", MAIN] as const) : (["serviceWall", SIDE] as const);
      corners.push([long, m, wall, n, { x, y: top - 1, z }]);
      corners.push(["outOfCourt", m, "outOfCourt", n, { x, y: top + 1, z }]);
    }
    for (const [a, na, b, nb, at] of corners)
      expect(shown(a, na, at) - shown(b, nb, at), `${a} and ${b}`).toBeGreaterThan(4);
  });

  it("set the Tambour apart from the Main Wall, and its faces from each other", () => {
    const { edge } = court.tambour;
    const at = { x: -hw, y: 1, z: hl - edge - 0.5 };
    const main = shown("mainWall", MAIN, at);
    const flat = shown("tambour", MAIN, at);
    expect(flat - main).toBeGreaterThan(12);
    expect(shown("tambour", { x: 0.6, y: 0, z: -0.8 }, at) - flat).toBeGreaterThan(12);
    // Its end, above the Grille Penthouse.
    expect(shown("tambour", DEDANS, at) - flat).toBeGreaterThan(12);
  });

  it("darken only towards the corners, with no step in the Main Wall at the roofs' height", () => {
    const at = (z: number, y: number) => cornerShade(court, MAIN, { x: -hw, y, z });
    expect(at(0, 1)).toBe(1);
    expect(at(-hl, 0)).toBeLessThan(0.5);
    expect(at(-hl - depth.dedans, 4)).toBeLessThan(0.5);
    for (let z = -hl; z <= hl; z += 0.25)
      expect(at(z, edgeHeight)).toBeCloseTo(at(z, edgeHeight + 1e-6));
  });

  it("cover just what the ball can hit", () => {
    const area = (ps: readonly { vertices: readonly Vec3[] }[]) => {
      let sum = 0;
      for (const { vertices } of ps) {
        const [o, ...vs] = vertices.map((v) => new Vector3(v.x, v.y, v.z));
        for (const v of vs) v.sub(o!);
        for (let i = 0; i < vs.length - 1; i++)
          sum += new Vector3().crossVectors(vs[i]!, vs[i + 1]!).length() / 2;
      }
      return sum;
    };
    const wall = (s: SurfaceId) => /wall|outOfCourt|tambour|joue/i.test(s);
    const colours = new Set<string>();
    const hit = polygons(court).filter((p) => wall(p.surface) && p.normal.y >= 0);
    for (const p of hit) colours.add(wallColour(p.surface, p.normal));
    expect(area(painted(court).filter((p) => colours.has(p.colour)))).toBeCloseTo(area(hit), 6);
  });
});

it("hangs the net and its cord from the height the ball must clear", () => {
  for (const strips of [netStrips(court, 0), netStrips(court, 0.01, 0.06)]) {
    const x = strips.flatMap((s) => s.vertices.map((v) => v.x));
    expect([Math.min(...x), Math.max(...x)]).toEqual([-hw, hw]);
    for (const { vertices } of strips)
      for (const v of vertices.slice(2)) expect(v.y).toBe(netHeightAt(court, v.x));
  }
  for (const s of netStrips(court, 0)) expect(s.vertices[0]!.y).toBe(0);
});

it("draws the crown inside the Grille", () => {
  const { u0, u1, y0, y1 } = court.openings.find((o) => o.id === "grille")!.rect;
  const [board, ...crown] = grille(court);
  expect(crown.length).toBeGreaterThan(0);
  for (const { vertices } of crown)
    for (const v of vertices) {
      expect(v.x).toBeGreaterThan(u0);
      expect(v.x).toBeLessThan(u1);
      expect(v.y).toBeGreaterThan(y0);
      expect(v.y).toBeLessThan(y1);
      // In front of its board.
      expect(v.z).toBeLessThan(board!.vertices[0]!.z);
    }
});
