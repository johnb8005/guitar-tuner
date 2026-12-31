// Audio transient detection. The class is serialised into an AudioWorklet (see
// worklet.ts), so it must not reference anything outside its own body.

export type Onset = {
  /** Sample index, counted from the detector's start */
  at: number;
  /** Peak level of the attack, 0..1 */
  peak: number;
};

export class OnsetDetector {
  /** 0 = only hard hits, 1 = light taps */
  sensitivity = 0.6;
  private readonly hop = 64;
  private readonly fastK: number;
  private readonly slowK: number;
  private readonly refractory: number;
  private readonly measure: number;
  private n = 0;
  private hopPeak = 0;
  private prevIn = 0;
  private dc = 0;
  private fast = 0;
  private slow = 0;
  private lastOnset = -1e9;
  private pending = -1;
  private pendingPeak = 0;

  constructor(sampleRate: number) {
    const hopSec = this.hop / sampleRate;
    this.fastK = 1 - Math.exp(-hopSec / 0.0015);
    this.slowK = 1 - Math.exp(-hopSec / 0.04);
    // 45 ms allows 16ths well past 250 bpm but ignores the body of the thud
    this.refractory = 0.045 * sampleRate;
    // Listen this long after the attack before judging how hard it was
    this.measure = 0.005 * sampleRate;
  }

  process(input: Float32Array): Onset[] {
    const out: Onset[] = [];
    // sensitivity 0 → 0.12, 1 → 0.004 of full scale
    const floor = 0.12 * Math.pow(0.004 / 0.12, this.sensitivity);
    for (let i = 0; i < input.length; i++) {
      const x = input[i]!;
      // DC blocker, ~30 Hz: keeps the thump, drops rumble and offset
      this.dc = x - this.prevIn + 0.996 * this.dc;
      this.prevIn = x;
      const a = Math.abs(this.dc);
      if (a > this.hopPeak) this.hopPeak = a;
      this.n++;
      if (this.n % this.hop) continue;

      const level = this.hopPeak;
      this.hopPeak = 0;
      this.fast += (level - this.fast) * this.fastK;

      if (this.pending >= 0) {
        this.pendingPeak = Math.max(this.pendingPeak, level);
        if (this.n - this.pending >= this.measure) {
          out.push({ at: this.pending, peak: Math.min(1, this.pendingPeak) });
          this.pending = -1;
        }
      } else if (
        this.fast > floor &&
        this.fast > this.slow * 1.6 &&
        this.n - this.lastOnset > this.refractory
      ) {
        this.pending = this.n - this.hop;
        this.lastOnset = this.pending;
        this.pendingPeak = level;
      }
      this.slow += (this.fast - this.slow) * this.slowK;
    }
    return out;
  }
}

/** Attack peak → velocity 0..1, on a dB scale so soft hits stay audible. */
export function peakToVelocity(peak: number, sensitivity: number): number {
  const db = 20 * Math.log10(Math.max(1e-5, peak));
  // More sensitivity shifts the whole curve towards quieter rooms
  const bottom = -18 - 30 * sensitivity;
  const v = (db - bottom) / 30;
  return Math.max(0.15, Math.min(1, 0.15 + 0.85 * v));
}
