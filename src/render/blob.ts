import { CanvasTexture } from "three";

/** A soft round shadow, drawn once and shared. */
let shadowTexture: CanvasTexture | null = null;
export function blobShadow(): CanvasTexture {
  if (shadowTexture) return shadowTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(0,0,0,0.55)");
  r.addColorStop(0.5, "rgba(0,0,0,0.3)");
  r.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  shadowTexture = new CanvasTexture(c);
  return shadowTexture;
}
