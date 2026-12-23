/**
 * The quick fade when a player is put somewhere else, e.g. for the next rest
 * (261). They fade out where they were, then in at the new place. Only the
 * figure waits: the game has already moved on, and takes input as ever.
 */

/** How long each half takes (s). */
export const FADE = 0.12;
/** The end of a fade: nothing left to do. */
export const FADED = 2 * FADE;

/**
 * The fade's time `delta` seconds on: up to `FADE` going out, then coming in.
 * It runs on the frame's own clock, not the game's, so it isn't left half done
 * when play is frozen. `moved` says the player isn't where they were last drawn.
 */
export function nextFade(t: number, moved: boolean, delta: number): number {
  // Still going out: the old place stays drawn.
  if (t < FADE) return Math.min(FADE, t + delta);
  // Moved again while coming in: out again from as faint as it was.
  if (moved) return Math.max(0, FADED - t);
  return Math.min(FADED, t + delta);
}

/** How solid the figure is, 0–1. */
export const fadeOpacity = (t: number): number => Math.min(1, Math.abs(t - FADE) / FADE);
