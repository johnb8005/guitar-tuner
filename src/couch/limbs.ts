// Short position histories for the two stick tips and two feet.

export const LIMB_IDS = ["handL", "handR", "footL", "footR"] as const;
export type LimbId = (typeof LIMB_IDS)[number];
export const isFoot = (id: LimbId) => id === "footL" || id === "footR";

export type Point = { x: number; y: number };
type Sample = Point & { t: number };

export class LimbTrack {
  private samples: Sample[] = [];

  /** t in milliseconds on the performance.now() clock */
  push(t: number, p: Point) {
    const last = this.samples.at(-1);
    if (last && t <= last.t) return;
    // A long gap means tracking was lost: don't draw a velocity across it
    if (last && t - last.t > 250) this.samples = [];
    this.samples.push({ t, x: p.x, y: p.y });
    if (this.samples.length > 24) this.samples.shift();
  }

  clear() {
    this.samples = [];
  }

  latest(): Sample | undefined {
    return this.samples.at(-1);
  }

  trail(): readonly Point[] {
    return this.samples.slice(-8);
  }

  /**
   * Vertical speed just after t, or null if the camera hasn't got there yet.
   * A strike stops dead; a hand on its way elsewhere keeps falling.
   */
  after(t: number): number | null {
    const b = this.samples.find((s) => s.t >= t + 20);
    const here = b && this.at(t);
    return here ? (b.y - here.y) / ((b.t - t) / 1000) : null;
  }

  /** Position and velocity (units/s) as seen at time t. */
  at(t: number): (Point & { vx: number; vy: number }) | null {
    let i = this.samples.length - 1;
    while (i >= 0 && this.samples[i]!.t > t) i--;
    const a = this.samples[i];
    if (!a || t - a.t > 200) return null;

    const next = this.samples[i + 1];
    if (next) {
      // The camera has already caught up: interpolate
      const u = (t - a.t) / (next.t - a.t);
      const dt = (next.t - a.t) / 1000;
      const prev = this.samples[i - 1];
      const inVy = prev
        ? (a.y - prev.y) / ((a.t - prev.t) / 1000)
        : (next.y - a.y) / dt;
      return {
        x: a.x + (next.x - a.x) * u,
        y: a.y + (next.y - a.y) * u,
        vx: (next.x - a.x) / dt,
        // Speed coming in only: after t the limb may already have bounced,
        // or be starting its next stroke
        vy: inVy,
      };
    }

    const prev = this.samples[i - 1];
    if (!prev) return { x: a.x, y: a.y, vx: 0, vy: 0 };
    const dt = (a.t - prev.t) / 1000;
    const vx = (a.x - prev.x) / dt;
    const vy = (a.y - prev.y) / dt;
    // The camera lags the mic: carry the stick on to where it should land
    const ahead = Math.min(0.08, (t - a.t) / 1000);
    return { x: a.x + vx * ahead, y: a.y + vy * ahead, vx, vy };
  }
}

export type Limbs = Record<LimbId, LimbTrack>;
export const createLimbs = (): Limbs => ({
  handL: new LimbTrack(),
  handR: new LimbTrack(),
  footL: new LimbTrack(),
  footR: new LimbTrack(),
});

type Landmark = Point & { visibility?: number };

// MediaPipe pose landmark indices: [elbow, wrist, index knuckle] and toes
const ARM = { handL: [13, 15, 19], handR: [14, 16, 20] } as const;
const TOE = { footL: 31, footR: 32 } as const;

/**
 * Stick tips and toes from one detected pose. The stick itself is invisible to
 * the pose model, so its tip is projected out of the hand by a forearm's
 * length. Teaching the zones uses the same estimate, which cancels most of the
 * error.
 */
export function pointsFromPose(
  lm: Landmark[],
  aspect: number,
  minVisibility = 0.4,
): Partial<Record<LimbId, Point>> {
  const out: Partial<Record<LimbId, Point>> = {};
  const seen = (p?: Landmark): p is Landmark =>
    !!p && (p.visibility ?? 1) >= minVisibility;
  for (const id of ["handL", "handR"] as const) {
    const [e, w, k] = ARM[id].map((i) => lm[i]);
    if (!seen(w) || !seen(e) || !k) continue;
    // Work in square units so angles are right on a wide image
    const fx = (w.x - e.x) * aspect;
    const fy = w.y - e.y;
    const dx = fx * 0.5 + (k.x - w.x) * aspect;
    const dy = fy * 0.5 + (k.y - w.y);
    const len = Math.hypot(dx, dy) || 1;
    const reach = Math.hypot(fx, fy);
    out[id] = {
      x: k.x + ((dx / len) * reach) / aspect,
      y: k.y + (dy / len) * reach,
    };
  }
  for (const id of ["footL", "footR"] as const) {
    const p = lm[TOE[id]];
    if (seen(p)) out[id] = { x: p.x, y: p.y };
  }
  return out;
}
