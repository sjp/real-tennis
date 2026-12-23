import { memo, useMemo } from "react";
import {
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
} from "three";
import { netStrips, painted } from "./courtLook.ts";
import { polygonGeometry } from "./geometry.ts";
import { serviceLineZ, faultLineX } from "../court/classify.ts";
import { collisionGeometry, type SurfaceId } from "../court/collision.ts";
import type { CourtDefinition, Vec3 } from "../court/types.ts";

const ROOF = "#8c8c8c";
const LINE = "#f2f2f2";

/** Colours of the lit surfaces. The rest are `painted`. */
function surfaceColour(s: SurfaceId): string | null {
  if (s === "floor") return "#7a2a22";
  if (s.startsWith("penthouse:") || s.startsWith("bandeau:")) return ROOF;
  if (s.startsWith("post:") || s === "netPost") return "#5a4632";
  return null;
}

/** Netting, one hole to a repeat. Far away it blurs into an even haze, not a shimmer. */
function nettingTexture(): DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4).fill(255);
  for (let i = 0; i < size * size; i++) {
    const twine = i % size < TWINE || i < TWINE * size;
    data[i * 4 + 3] = twine ? 255 : 0;
  }
  const t = new DataTexture(data, size, size);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** The twine's width, in the texture's pixels, and the size of a hole in metres: both larger than life. */
const TWINE = 4;
const HOLE = 0.09;

/** Flat upright polygons hung with netting. */
function nettingGeometry(polys: Parameters<typeof polygonGeometry>[0]) {
  const g = polygonGeometry(polys);
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  const uv: number[] = [];
  for (let i = 0; i < p.count; i++)
    uv.push((n.getX(i) === 0 ? p.getX(i) : p.getZ(i)) / HOLE, p.getY(i) / HOLE);
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  return g;
}

interface Stripe {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

function floorLines(court: CourtDefinition): Stripe[] {
  const hw = court.floor.width / 2;
  const hl = court.floor.length / 2;
  const half = court.lineWidth / 2;
  const across = (z: number): Stripe => ({ x0: -hw, x1: hw, z0: z - half, z1: z + half });
  const lineZ = serviceLineZ(court);
  const fx = faultLineX(court);
  return [
    ...court.chaseLines.map((l) =>
      across(l.side === "service" ? -hl + l.distance : lineZ - l.distance),
    ),
    across(lineZ),
    { x0: fx - half, x1: fx + half, z0: lineZ, z1: hl },
  ];
}

export const Court = memo(function Court({ court }: { court: CourtDefinition }) {
  const { surfaces, walls, openings, net, netting, lines } = useMemo(() => {
    const prims = collisionGeometry(court);
    const bySurface = new Map<string, { vertices: readonly Vec3[]; normal: Vec3 }[]>();
    const sensors: { vertices: readonly Vec3[]; normal: Vec3 }[] = [];
    for (const p of prims) {
      // The Grille has a board at its back instead.
      if (p.kind === "opening" && p.opening !== "grille") sensors.push(p);
      if (p.kind !== "polygon") continue;
      const colour = surfaceColour(p.surface);
      if (!colour) continue;
      bySurface.set(colour, [...(bySurface.get(colour) ?? []), p]);
    }
    return {
      surfaces: [...bySurface].map(([colour, polys]) => ({
        colour,
        geometry: polygonGeometry(polys),
      })),
      walls: polygonGeometry(painted(court)),
      openings: nettingGeometry(sensors),
      net: nettingGeometry(netStrips(court, 0)),
      netting: nettingTexture(),
      lines: polygonGeometry(
        floorLines(court).map((s) => ({
          vertices: [
            { x: s.x0, y: 0.002, z: s.z0 },
            { x: s.x1, y: 0.002, z: s.z0 },
            { x: s.x1, y: 0.002, z: s.z1 },
            { x: s.x0, y: 0.002, z: s.z1 },
          ],
          normal: { x: 0, y: 1, z: 0 },
        })),
      ),
    };
  }, [court]);

  return (
    <group>
      {surfaces.map(({ colour, geometry }) => (
        <mesh key={colour} geometry={geometry}>
          <meshStandardMaterial color={colour} roughness={0.9} />
        </mesh>
      ))}
      <mesh geometry={lines}>
        <meshStandardMaterial color={LINE} />
      </mesh>
      {/* Not lit or tone mapped: the shades are chosen to tell the walls apart. */}
      <mesh geometry={walls}>
        <meshBasicMaterial vertexColors toneMapped={false} />
      </mesh>
      {/* Seen from the court only, so it's clear from behind the Dedans. */}
      <mesh geometry={openings}>
        <meshBasicMaterial map={netting} transparent opacity={0.4} depthWrite={false} />
      </mesh>
      <mesh geometry={net}>
        <meshBasicMaterial
          map={netting}
          color="#c8c8c8"
          opacity={0.45}
          transparent
          depthWrite={false}
          side={DoubleSide}
          forceSinglePass
        />
      </mesh>
    </group>
  );
});
