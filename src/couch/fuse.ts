// Fusion: the mic says *when* and *how hard*, the camera says *what*.

import { isFoot, LIMB_IDS, type LimbId, type Limbs, type Point } from "./limbs";
import type { KitLayout, Zone, ZoneId } from "./zones";

const HAND_ZONES: ZoneId[] = [
  "snare",
  "tomHigh",
  "tomLow",
  "hat",
  "ride",
  "crash1",
  "crash2",
];

/** Downward speed (image heights/s) that counts as a full strike. */
const FULL_SWING = { hand: 0.9, foot: 0.35 };
const MIN_SCORE = 0.18;
/** Limbs landing this much later (s) than the first belong to the next hit. */
const TOGETHER = 0.05;

export type Strike = { zone: ZoneId; limb: LimbId; score: number };

const distance = (p: Point, z: Zone, aspect: number) =>
  Math.hypot((p.x - z.x) * aspect, p.y - z.y) / z.r;

function nearest(p: Point, layout: KitLayout, aspect: number) {
  let zone = HAND_ZONES[0]!;
  let d = Infinity;
  for (const id of HAND_ZONES) {
    const di = distance(p, layout[id], aspect);
    if (di < d) [zone, d] = [id, di];
  }
  return { zone, d };
}

/** How strongly a limb is on its way down at time t, 0..1. */
export function swing(limbs: Limbs, limb: LimbId, t: number): number {
  const s = limbs[limb].at(t);
  if (!s) return 0;
  const full = isFoot(limb) ? FULL_SWING.foot : FULL_SWING.hand;
  const speed = Math.max(0, Math.min(1, s.vy / full));
  const after = limbs[limb].after(t);
  return after !== null && after > s.vy * 0.5 ? speed * 0.15 : speed;
}

/**
 * Every piece struck by the transient at time t. Several limbs can land
 * together (kick + ride + snare is one transient), so any limb that is clearly
 * swinging counts, not only the best one.
 */
export function resolveStrikes(
  limbs: Limbs,
  layout: KitLayout,
  t: number,
  aspect: number,
): Strike[] {
  const found: (Strike & { eta: number })[] = [];
  for (const limb of LIMB_IDS) {
    const s = limbs[limb].at(t);
    if (!s) continue;
    const speed = swing(limbs, limb, t);
    let zone: ZoneId;
    let d: number;
    if (isFoot(limb)) {
      zone = limb === "footL" ? "kickL" : "kickR";
      // Feet are told apart by the pose model, so position matters less
      d = distance(s, layout[zone], aspect) * 0.4;
    } else ({ zone, d } = nearest(s, layout, aspect));
    const near = Math.exp(-Math.pow(Math.max(0, d - 1) / 1.6, 2));
    // Seconds until this limb reaches its pad at the current speed
    const eta = s.vy > 0 ? Math.max(0, (layout[zone].y - s.y) / s.vy) : 0;
    found.push({ zone, limb, score: speed * near, eta });
  }
  // In fast playing one foot is already on its way down for the next note while
  // the other lands. Compared, not absolute, so a pad taught slightly too low
  // still plays when only one limb is moving.
  const first = Math.min(
    ...found.filter((f) => f.score >= MIN_SCORE).map((f) => f.eta),
  );
  for (const f of found)
    if (f.eta > first)
      f.score *= Math.exp(-Math.pow((f.eta - first) / TOGETHER, 2));
  found.sort((a, b) => b.score - a.score);
  const best = found[0];
  if (!best || best.score < MIN_SCORE) return [];
  const used = new Set<ZoneId>();
  return found
    .filter((f) => {
      if (f.score < Math.max(MIN_SCORE, best.score * 0.4) || used.has(f.zone))
        return false;
      used.add(f.zone);
      return true;
    })
    .map(({ zone, limb, score }) => ({ zone, limb, score }));
}

/** While teaching: where the likeliest limb landed, or null if none moved. */
export function strikePoint(
  limbs: Limbs,
  zone: ZoneId,
  t: number,
): Point | null {
  const candidates: LimbId[] =
    zone === "kickL"
      ? ["footL"]
      : zone === "kickR"
        ? ["footR"]
        : ["handL", "handR"];
  const best = candidates
    .map((id) => ({ s: limbs[id].at(t), v: swing(limbs, id, t) }))
    .sort((a, b) => b.v - a.v)[0];
  return best?.s && best.v > 0.1 ? { x: best.s.x, y: best.s.y } : null;
}

/** Centre and size of a zone from a few practice hits. */
export function zoneFromHits(hits: Point[], aspect: number): Zone {
  const mid = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    const h = s.length >> 1;
    return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
  };
  const x = mid(hits.map((h) => h.x));
  const y = mid(hits.map((h) => h.y));
  const spread = mid(hits.map((h) => Math.hypot((h.x - x) * aspect, h.y - y)));
  return { x, y, r: Math.max(0.055, Math.min(0.11, spread * 2)) };
}
