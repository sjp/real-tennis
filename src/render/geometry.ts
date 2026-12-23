import { BufferGeometry, Color, Float32BufferAttribute } from "three";
import type { Vec3 } from "../court/types.ts";

interface Polygon {
  readonly vertices: readonly Vec3[];
  readonly normal: Vec3;
  readonly colour?: string;
  /** How bright the colour is at a vertex, 0–1. */
  readonly shade?: (p: Vec3) => number;
}

/**
 * Triangulates convex polygons into one geometry, wound to face their normals.
 * Coloured by vertex if they have colours: all of them, or none.
 */
export function polygonGeometry(polys: readonly Polygon[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const paint = new Color();
  for (const { vertices: vs, normal: n, colour, shade } of polys) {
    for (let i = 1; i < vs.length - 1; i++) {
      let [a, b, c] = [vs[0]!, vs[i]!, vs[i + 1]!];
      const cross = {
        x: (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y),
        y: (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z),
        z: (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x),
      };
      if (cross.x * n.x + cross.y * n.y + cross.z * n.z < 0) [b, c] = [c, b];
      for (const p of [a, b, c]) {
        pos.push(p.x, p.y, p.z);
        nor.push(n.x, n.y, n.z);
        if (colour)
          col.push(
            ...paint
              .set(colour)
              .multiplyScalar(shade?.(p) ?? 1)
              .toArray(),
          );
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new Float32BufferAttribute(nor, 3));
  if (col.length > 0) g.setAttribute("color", new Float32BufferAttribute(col, 3));
  return g;
}
