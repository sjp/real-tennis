import { describe, expect, it } from "vitest";
import { collisionGeometry, netHeightAt, tileAround, type CollisionPolygon } from "./collision.ts";
import { standardCourt as court } from "./standard.ts";
import type { Vec3, WallRect } from "./types.ts";

const prims = collisionGeometry(court);
const polygons = prims.filter((p): p is CollisionPolygon => p.kind === "polygon");
const sub = (a: Vec3, b: Vec3) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;

describe("collisionGeometry", () => {
  it("makes flat polygons with unit normals", () => {
    for (const p of polygons) {
      expect(Math.hypot(p.normal.x, p.normal.y, p.normal.z)).toBeCloseTo(1);
      for (const v of p.vertices) expect(dot(sub(v, p.vertices[0]!), p.normal)).toBeCloseTo(0);
    }
  });

  it("faces every surface into the court", () => {
    const inside = { x: 0, y: 3, z: 0 };
    const backwards = polygons
      .filter((p) => !p.surface.startsWith("joue:"))
      // The tambour's top faces up, above the test point.
      .filter((p) => !(p.normal.y === 1 && p.vertices[0]!.y > inside.y))
      // Its end faces the Grille Wall, away from the test point (245).
      .filter((p) => !(p.surface === "tambour" && p.normal.z === 1))
      .filter((p) => dot(sub(inside, p.vertices[0]!), p.normal) <= 0)
      .map((p) => p.surface);
    expect(backwards).toEqual([]);
  });

  it("closes the Tambour's end above the Grille Penthouse (245)", () => {
    const hl = court.floor.length / 2;
    const x0 = -court.floor.width / 2;
    const x1 = x0 + court.tambour.projection;
    const y0 = court.penthouses.edgeHeight;
    const y1 = court.outOfCourtHeight.main;
    const end = polygons.find((p) => p.surface === "tambour" && p.normal.z === 1)!;
    expect(end.vertices).toEqual([
      { x: x0, y: y0, z: hl },
      { x: x0, y: y1, z: hl },
      { x: x1, y: y1, z: hl },
      { x: x1, y: y0, z: hl },
    ]);
    const segments = prims.filter((p) => p.kind === "segment");
    expect(segments).toContainEqual(
      expect.objectContaining({ surface: "tambour", a: end.vertices[3], b: end.vertices[2] }),
    );
    expect(segments).toContainEqual(
      expect.objectContaining({ surface: "outOfCourt", a: end.vertices[1], b: end.vertices[2] }),
    );
  });

  it("gives each post-less opening edges at its sill, lintel and ends (195)", () => {
    const segments = prims.filter((p) => p.kind === "segment");
    for (const o of court.openings.filter((o) => !o.post)) {
      const ys = segments.filter((p) => p.a.y === p.b.y).map((p) => p.a.y);
      expect(ys).toContain(o.rect.y0);
      expect(ys).toContain(o.rect.y1);
      // Each end has an edge: its own, or the next gallery's post.
      const uOf = (v: Vec3) => (o.wall === "side" ? v.z : v.x);
      for (const end of ["u0", "u1"] as const) {
        const edge = segments.find(
          (p) => p.a.y !== p.b.y && uOf(p.a) === o.rect[end] && uOf(p.b) === o.rect[end],
        );
        expect(edge, `${o.id} ${end}`).toBeDefined();
      }
    }
  });

  it("has one sensor per opening", () => {
    const sensors = prims.filter((p) => p.kind === "opening").map((p) => p.opening);
    expect(sensors.toSorted()).toEqual(court.openings.map((o) => o.id).toSorted());
  });

  it("splits the Side Penthouse into the Service Penthouse at the net (Law 2)", () => {
    const service = polygons.find((p) => p.surface === "penthouse:service")!;
    expect(Math.min(...service.vertices.map((v) => v.z))).toBe(0);
    const edges = prims.filter((p) => p.kind === "segment").map((p) => p.surface);
    expect(edges).toContain("penthouseEdge:service");
    expect(edges).toContain("penthouseEdge:side");
  });

  it("gives joues to the Dedans, Grille, Last and Winning Galleries", () => {
    const joues = new Set(
      polygons.filter((p) => p.surface.startsWith("joue:")).map((p) => p.surface),
    );
    expect([...joues].toSorted()).toEqual([
      "joue:dedans",
      "joue:grille",
      "joue:lastGallery",
      "joue:winningGallery",
    ]);
  });

  it("gives an opening with no depth no joues (195)", () => {
    const flat = {
      ...court,
      openings: court.openings.map((o) => (o.id === "dedans" ? { ...o, depth: 0 } : o)),
    };
    const surfaces = collisionGeometry(flat)
      .filter((p) => p.kind === "polygon")
      .map((p) => p.surface);
    expect(surfaces).not.toContain("joue:dedans");
    expect(surfaces).toContain("joue:grille");
  });
});

describe("netHeightAt", () => {
  it("is 0.91 m in the centre and 1.52 m at each end (Law 5)", () => {
    const hw = court.floor.width / 2;
    expect(netHeightAt(court, 0)).toBeCloseTo(0.914, 3);
    expect(netHeightAt(court, -hw)).toBeCloseTo(1.524, 3);
    expect(netHeightAt(court, hw)).toBeCloseTo(1.524, 3);
  });
});

describe("tileAround", () => {
  it("covers the area outside the holes exactly", () => {
    const outer = { u0: 0, u1: 10, y0: 0, y1: 4 };
    const holes = [
      { u0: 2, u1: 4, y0: 1, y1: 3 },
      { u0: 6, u1: 7, y0: 1, y1: 3 },
    ];
    const area = tileAround(outer, holes).reduce((a, r) => a + (r.u1 - r.u0) * (r.y1 - r.y0), 0);
    expect(area).toBeCloseTo(40 - 4 - 2);
  });

  const outer = { u0: 0, u1: 10, y0: 0, y1: 4 };
  const area = (rs: readonly WallRect[]) =>
    rs.reduce((a, r) => a + (r.u1 - r.u0) * (r.y1 - r.y0), 0);
  const overlap = (a: WallRect, b: WallRect) =>
    Math.min(a.u1, b.u1) > Math.max(a.u0, b.u0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
  const valid = (tiles: readonly WallRect[], holes: readonly WallRect[]) => {
    for (const t of tiles) {
      expect(t.u0 >= outer.u0 && t.u1 <= outer.u1 && t.y0 >= outer.y0 && t.y1 <= outer.y1).toBe(
        true,
      );
      expect(holes.some((h) => overlap(t, h))).toBe(false);
      expect(tiles.some((o) => o !== t && overlap(o, t))).toBe(false);
    }
  };

  it("clips a hole that runs past the outer edge", () => {
    const holes = [{ u0: -2, u1: 2, y0: 1, y1: 3 }];
    const tiles = tileAround(outer, holes);
    valid(tiles, holes);
    expect(area(tiles)).toBeCloseTo(40 - 2 * 2);
  });

  it("tiles around overlapping holes once", () => {
    const holes = [
      { u0: 2, u1: 5, y0: 1, y1: 3 },
      { u0: 4, u1: 7, y0: 0, y1: 2 },
    ];
    const tiles = tileAround(outer, holes);
    valid(tiles, holes);
    // The union of the holes: 6 + 6 - 1.
    expect(area(tiles)).toBeCloseTo(40 - 11);
  });
});
