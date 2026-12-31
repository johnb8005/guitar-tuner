// Canvas meters: scrolling waveform and the per-piece hit history.

import type { CouchSession } from "../session";
import { ZONES, type ZoneId } from "../zones";

export const HISTORY_SECONDS = 2.5;

export function fitCanvas(c: HTMLCanvasElement) {
  const dpr = Math.min(2, window.devicePixelRatio);
  const w = Math.round(c.clientWidth * dpr);
  const h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, w, h);
  return { g, w, h, dpr };
}

export class Waveform {
  private peaks: { at: number; v: number }[] = [];
  private buf = new Float32Array(2048);

  draw(c: HTMLCanvasElement, session: CouchSession, now: number) {
    if (session.meter) {
      session.meter.getFloatTimeDomainData(this.buf);
      let v = 0;
      // The newest ~17 ms, about one screen frame
      for (let i = this.buf.length - 800; i < this.buf.length; i++)
        v = Math.max(v, Math.abs(this.buf[i]!));
      this.peaks.push({ at: now, v });
    }
    const from = now - HISTORY_SECONDS * 1000;
    while (this.peaks[0] && this.peaks[0].at < from) this.peaks.shift();

    const { g, w, h, dpr } = fitCanvas(c);
    g.fillStyle = "rgba(255,255,255,0.12)";
    g.fillRect(0, h / 2, w, dpr);
    const recent = session.hits.slice(-60);
    let k = 0;
    const bar = 3 * dpr;
    // One bar per slot, loudest peak wins; coloured by the hit that caused it
    const slots = new Map<number, { v: number; color: string }>();
    for (const p of this.peaks) {
      while (recent[k + 1] && recent[k + 1]!.at <= p.at) k++;
      const hit = recent[k];
      const color =
        hit && hit.at <= p.at && p.at - hit.at < 250
          ? ZONES[hit.zone].color
          : "#71717a";
      // Slots are fixed in time so bars glide instead of flickering
      const slot = Math.floor(p.at / 22);
      const old = slots.get(slot);
      if (!old || old.v < p.v) slots.set(slot, { v: p.v, color });
    }
    for (const [slot, s] of slots) {
      const x = ((slot * 22 - from) / (HISTORY_SECONDS * 1000)) * w;
      const y = Math.max(dpr, Math.min(1, Math.sqrt(s.v)) * h * 0.92);
      g.fillStyle = s.color;
      g.fillRect(x, (h - y) / 2, bar, y);
    }
  }
}

export function drawHistory(
  c: HTMLCanvasElement,
  session: CouchSession,
  zone: ZoneId,
  now: number,
) {
  const { g, w, h, dpr } = fitCanvas(c);
  g.fillStyle = "rgba(255,255,255,0.08)";
  g.fillRect(0, h / 2, w, dpr);
  g.fillStyle = ZONES[zone].color;
  for (const hit of session.hits.slice(-80)) {
    if (hit.zone !== zone) continue;
    const u = 1 - (now - hit.at) / (HISTORY_SECONDS * 1000);
    if (u < 0) continue;
    const y = h * (0.3 + 0.7 * hit.vel);
    g.globalAlpha = 0.3 + 0.7 * u;
    g.fillRect(u * (w - 2 * dpr), (h - y) / 2, 2 * dpr, y);
  }
  g.globalAlpha = 1;
}
