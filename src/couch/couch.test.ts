import { describe, expect, test } from "bun:test";
import { demoOnsets, demoPosition, DEMO_LENGTH } from "./demo";
import { resolveStrikes, strikePoint, zoneFromHits } from "./fuse";
import { createLimbs, LIMB_IDS, pointsFromPose } from "./limbs";
import { OnsetDetector, peakToVelocity } from "./onset";
import { DEFAULT_LAYOUT } from "./zones";

const RATE = 48000;

/** Cushion thuds: a decaying low thump plus a noisy slap, over room noise. */
function thuds(times: number[], levels: number[], seconds: number) {
  const x = new Float32Array(seconds * RATE);
  for (let i = 0; i < x.length; i++) x[i] = (Math.random() - 0.5) * 0.004;
  times.forEach((t, k) => {
    const o = Math.round(t * RATE);
    for (let i = 0; i < 0.15 * RATE && o + i < x.length; i++) {
      const s = i / RATE;
      x[o + i]! +=
        levels[k]! *
        (Math.cos(2 * Math.PI * 95 * s) * Math.exp(-s / 0.025) * 0.7 +
          (Math.random() - 0.5) * Math.exp(-s / 0.004) * 0.6);
    }
  });
  return x;
}

function detect(x: Float32Array) {
  const d = new OnsetDetector(RATE);
  const out = [];
  for (let i = 0; i + 128 <= x.length; i += 128)
    out.push(...d.process(x.subarray(i, i + 128)));
  return out;
}

describe("onset detector", () => {
  test("finds each thud once, within 3 ms", () => {
    const times = Array.from({ length: 24 }, (_, i) => 0.3 + i * 0.087);
    const hits = detect(
      thuds(
        times,
        times.map((_, i) => (i % 3 ? 0.3 : 0.6)),
        3,
      ),
    );
    expect(hits.length).toBe(times.length);
    hits.forEach((h, i) =>
      expect(Math.abs(h.at / RATE - times[i]!)).toBeLessThan(0.003),
    );
  });

  test("hears a ghost note right after an accent", () => {
    const times = Array.from({ length: 20 }, (_, i) => 0.3 + i * 0.09);
    const levels = times.map((_, i) => (i % 2 ? 0.7 : 0.2));
    for (let run = 0; run < 10; run++)
      expect(detect(thuds(times, levels, 3)).length).toBe(times.length);
  });

  test("stays quiet on room noise", () => {
    expect(detect(thuds([], [], 4))).toEqual([]);
  });

  test("harder hits give higher velocity", () => {
    const [soft, hard] = detect(thuds([0.3, 1], [0.08, 0.6], 2));
    expect(peakToVelocity(hard!.peak, 0.6)).toBeGreaterThan(
      peakToVelocity(soft!.peak, 0.6) + 0.2,
    );
  });
});

/**
 * Play the demo through a simulated camera and score the zone guesses.
 * `lagMs` is camera delay minus how long the fusion waits.
 */
function playThrough(fps: number, lagMs: number) {
  const limbs = createLimbs();
  const aspect = 16 / 9;
  let right = 0;
  let total = 0;
  let extra = 0;
  let frame = 0;
  for (const o of demoOnsets(0.5, 0.5 + DEMO_LENGTH * 2)) {
    // Only frames captured at least `lagMs` ago have arrived
    for (; (frame / fps) * 1000 <= o.t * 1000 - lagMs; frame++)
      for (const id of LIMB_IDS)
        limbs[id].push(
          (frame / fps) * 1000,
          demoPosition(id, frame / fps, DEFAULT_LAYOUT),
        );
    const got = resolveStrikes(limbs, DEFAULT_LAYOUT, o.t * 1000, aspect).map(
      (s) => s.zone,
    );
    total += o.zones.length;
    right += o.zones.filter((z) => got.includes(z)).length;
    extra += got.filter((z) => !o.zones.includes(z)).length;
  }
  return { recall: right / total, extra: extra / total };
}

describe("fusion", () => {
  test("follows a 172 bpm double-kick groove with no added delay", () => {
    for (const [fps, lag] of [
      [60, 20],
      [60, 40],
      [30, 20],
    ] as const) {
      const r = playThrough(fps, lag);
      expect(r.recall).toBeGreaterThan(0.95);
      expect(r.extra).toBeLessThan(0.1);
    }
  });

  test("waiting for the camera removes phantom hits", () => {
    const r = playThrough(60, 40 - 80);
    expect(r.recall).toBeGreaterThan(0.95);
    expect(r.extra).toBeLessThan(0.02);
  });

  test("waiting rescues a slow webcam", () => {
    const now = playThrough(30, 60);
    const waited = playThrough(30, 60 - 60);
    expect(waited.recall).toBeGreaterThan(now.recall + 0.2);
    expect(waited.extra).toBeLessThan(now.extra);
  });

  test("ignores a transient when nobody is swinging", () => {
    const limbs = createLimbs();
    for (let t = 0; t < 300; t += 16)
      for (const id of LIMB_IDS) limbs[id].push(t, { x: 0.43, y: 0.6 });
    expect(resolveStrikes(limbs, DEFAULT_LAYOUT, 300, 16 / 9)).toEqual([]);
    expect(strikePoint(limbs, "snare", 300)).toBeNull();
  });
});

test("teaching a zone shrugs off one stray hit", () => {
  const z = zoneFromHits(
    [
      { x: 0.5, y: 0.5 },
      { x: 0.51, y: 0.5 },
      { x: 0.5, y: 0.51 },
      { x: 0.9, y: 0.1 },
    ],
    16 / 9,
  );
  expect(z.x).toBeCloseTo(0.505, 2);
  expect(z.y).toBeCloseTo(0.5, 1);
});

test("stick tips extend past the hand, hidden limbs are skipped", () => {
  const lm = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    visibility: 0,
  }));
  lm[13] = { x: 0.2, y: 0.5, visibility: 1 };
  lm[15] = { x: 0.3, y: 0.5, visibility: 1 };
  lm[19] = { x: 0.33, y: 0.5, visibility: 1 };
  const p = pointsFromPose(lm, 16 / 9);
  expect(p.handL!.x).toBeCloseTo(0.43, 3);
  expect(p.handL!.y).toBeCloseTo(0.5, 5);
  expect(p.handR).toBeUndefined();
  expect(p.footL).toBeUndefined();
});
