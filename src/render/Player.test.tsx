// @vitest-environment happy-dom
import { createRoot, extend, type ReconcilerRoot, type RootState } from "@react-three/fiber";
import { act } from "react";
import {
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  type BufferGeometry,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Athlete } from "../game/player.ts";
import { Player } from "./Player.tsx";
import { OPPONENT_TRIM } from "./playState.ts";

vi.mock("./blob.ts", () => ({ blobShadow: () => null }));
vi.mock("./media.ts", () => ({ useReducedMotion: () => false }));

extend({ Group, Mesh, MeshBasicMaterial, PlaneGeometry });
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const FRAME = 1 / 60;
const at = (x: number): Athlete => ({
  id: "p",
  motion: { position: { x, z: -5 }, velocity: { x: 0, z: 0 } },
  end: "service",
  shot: "cut",
  serveStyle: 0,
  swing: null,
  serve: null,
  struck: null,
});

let root: ReconcilerRoot<HTMLCanvasElement>;
let state: RootState;
let time = 0;
/** Where each player is now. */
const now = { player: at(-2), opponent: at(2) };

/** No graphics here: only what it's asked to draw. */
const renderer = () =>
  ({
    render: () => undefined,
    setPixelRatio: () => undefined,
    setSize: () => undefined,
    dispose: () => undefined,
    forceContextLoss: () => undefined,
    shadowMap: {},
    xr: { addEventListener: () => undefined, removeEventListener: () => undefined },
  }) as unknown as WebGLRenderer;

function frames(n: number) {
  for (let i = 0; i < n; i++) {
    time += FRAME;
    state.advance(time);
  }
}

/** Every mesh of the player drawn `i`th, each one draw call. */
function meshes(i: number): Mesh[] {
  const found: Mesh[] = [];
  state.scene.children[i]!.traverse((o: Object3D) => {
    if (o instanceof Mesh) found.push(o as Mesh);
  });
  return found;
}

const opacities = (i: number) =>
  meshes(i).flatMap(({ material: m }) =>
    m instanceof MeshStandardMaterial && m.vertexColors ? [m.opacity] : [],
  );

beforeEach(async () => {
  time = 0;
  Object.assign(now, { player: at(-2), opponent: at(2) });
  root = createRoot(document.createElement("canvas"));
  await root.configure({
    gl: renderer,
    frameloop: "never",
    size: { width: 100, height: 100, top: 0, left: 0 },
  });
  await act(async () => {
    state = root
      .render(
        <>
          <Player view={() => ({ athlete: now.player, time })} />
          <Player view={() => ({ athlete: now.opponent, time })} trim={OPPONENT_TRIM} />
        </>,
      )
      .getState();
    await Promise.resolve();
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

it("takes few draw calls a player: the 14 parts that move, the strings and the shadow", () => {
  expect(meshes(0)).toHaveLength(16);
  // See-through and two-sided, they'd take two calls.
  const twice = meshes(0).filter(
    ({ material: m }) =>
      m instanceof MeshStandardMaterial && m.side === DoubleSide && !m.forceSinglePass,
  );
  expect(twice).toEqual([]);
});

it("fades one player without the other", () => {
  frames(30);
  expect(new Set([...opacities(0), ...opacities(1)])).toEqual(new Set([1]));
  now.opponent = at(-4);
  frames(4);
  expect(new Set(opacities(0))).toEqual(new Set([1]));
  expect(opacities(1)).toHaveLength(14);
  expect(Math.max(...opacities(1))).toBeLessThan(0.9);
  frames(30);
  expect(new Set(opacities(1))).toEqual(new Set([1]));
});

it("frees its geometries and materials when it goes", async () => {
  const used = new Set<BufferGeometry | Material>(
    meshes(0).flatMap(({ geometry, material: m }) =>
      m instanceof MeshStandardMaterial ? [geometry, m] : [],
    ),
  );
  // 12 kinds of part, and the body's and strings' materials.
  expect(used.size).toBe(14);
  const freed = new Set<unknown>();
  for (const u of used)
    (u as BufferGeometry).addEventListener("dispose", () => {
      freed.add(u);
    });
  await act(async () => {
    root.render(null);
    await Promise.resolve();
  });
  expect(freed).toEqual(used);
});
