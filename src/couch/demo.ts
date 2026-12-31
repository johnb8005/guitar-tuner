// A scripted drummer. It only produces limb positions and transients; the
// fusion code still has to work out which piece was hit, exactly as it does
// for a real player.

import type { LimbId, Point } from "./limbs";
import type { KitLayout, ZoneId } from "./zones";

const BPM = 172;
/** Seconds per 16th note */
const STEP = 60 / BPM / 4;
const STEPS = 64;

type Note = { step: number; limb: LimbId; zone: ZoneId; vel: number };

function groove(): Note[] {
  const n: Note[] = [];
  const add = (step: number, limb: LimbId, zone: ZoneId, vel: number) =>
    n.push({ step, limb, zone, vel });
  for (let bar = 0; bar < 4; bar++) {
    const o = bar * 16;
    const last = bar === 3;
    // Double kick: gallops for two bars, then straight 16ths
    for (let s = 0; s < 16; s++) {
      if (bar < 2 && s % 4 === 1) continue;
      if (last && s >= 8 && s % 2) continue;
      add(o + s, s % 2 ? "footL" : "footR", s % 2 ? "kickL" : "kickR", 0.8);
    }
    if (bar === 0) add(o, "handL", "crash1", 1);
    else if (bar === 2) add(o, "handL", "crash2", 1);
    const ride: ZoneId = bar < 2 ? "hat" : "ride";
    for (let s = 0; s < (last ? 8 : 16); s += 4)
      add(o + s, "handR", ride, s % 8 ? 0.6 : 0.8);
    add(o + 4, "handL", "snare", 0.95);
    if (!last) add(o + 12, "handL", "snare", 0.95);
  }
  // Fill into the loop point
  const fill: ZoneId[] = ["snare", "tomHigh", "tomHigh", "tomLow"];
  fill.forEach((z, i) =>
    add(56 + i * 2, i % 2 ? "handR" : "handL", z, 0.85 + i * 0.04),
  );
  return n.sort((a, b) => a.step - b.step);
}

export const DEMO_NOTES = groove();
export const DEMO_LENGTH = STEPS * STEP;

/** Transients in (from, to], in seconds since the start; loops forever. */
export function demoOnsets(
  from: number,
  to: number,
): { t: number; vel: number; zones: ZoneId[] }[] {
  const out: { t: number; vel: number; zones: ZoneId[] }[] = [];
  const first = Math.floor(from / STEP);
  for (let s = Math.max(0, first); s * STEP <= to; s++) {
    if (s * STEP <= from && !(s === 0 && from < 0)) continue;
    const hits = DEMO_NOTES.filter((n) => n.step === s % STEPS);
    if (hits.length)
      out.push({
        t: s * STEP,
        vel: Math.max(...hits.map((h) => h.vel)),
        zones: hits.map((h) => h.zone),
      });
  }
  return out;
}

/** Where a limb is at time t (seconds). */
export function demoPosition(
  limb: LimbId,
  t: number,
  layout: KitLayout,
): Point {
  const notes = DEMO_NOTES.filter((n) => n.limb === limb);
  const pos = (((t / STEP) % STEPS) + STEPS) % STEPS;
  let i = notes.findIndex((n) => n.step > pos);
  if (i < 0) i = notes.length;
  const next = notes[i % notes.length]!;
  const prev = notes[(i - 1 + notes.length) % notes.length]!;
  const toNext = (next.step - pos + STEPS) % STEPS || STEPS;
  const span = (next.step - prev.step + STEPS) % STEPS || STEPS;
  const a = layout[prev.zone];
  const b = layout[next.zone];

  // Travel early, then a quick stroke down that lands exactly on the note
  const since = (span - toNext) * STEP;
  const left = toNext * STEP;
  const travel = Math.min(1, since / Math.max(0.05, span * STEP - 0.08));
  const ease = travel * travel * (3 - 2 * travel);
  const foot = limb === "footL" || limb === "footR";
  const height = foot ? 0.045 : Math.min(0.16, span * STEP * 0.4);
  const up = Math.min(1, since / Math.min(0.1, span * STEP * 0.5));
  const down = Math.min(1, left / Math.min(0.11, span * STEP * 0.5));
  return {
    x: a.x + (b.x - a.x) * ease,
    y: a.y + (b.y - a.y) * ease - height * Math.min(up, down),
  };
}
