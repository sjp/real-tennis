import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { BallMesh } from "./Ball.tsx";

// No canvas here: only which meshes it asks for.
vi.mock("@react-three/fiber", () => ({ useFrame: () => undefined, useThree: () => undefined }));
vi.mock("./blob.ts", () => ({ blobShadow: () => null }));
const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("./media.ts", () => ({ useReducedMotion: () => motion.reduced }));

const meshes = () =>
  renderToStaticMarkup(<BallMesh ball={{ current: null }} />).match(/<mesh[ >]/g)?.length;

beforeEach(() => {
  motion.reduced = false;
  // React DOM doesn't know the scene's elements.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

it("draws the ball, its shadow and its trail in one draw call each", () => {
  expect(meshes()).toBe(3);
});

it("draws no trail with reduced motion", () => {
  motion.reduced = true;
  expect(meshes()).toBe(2);
});
