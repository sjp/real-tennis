import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { standardCourt } from "../court/standard.ts";
import { Court } from "./Court.tsx";

it("draws the court in few draw calls", () => {
  // React DOM doesn't know the scene's elements.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const html = renderToStaticMarkup(<Court court={standardCourt} />);
  // Floor, roofs, posts, floor lines, walls, the openings' netting and the net.
  expect(html.match(/<mesh[ >]/g)).toHaveLength(7);
});
