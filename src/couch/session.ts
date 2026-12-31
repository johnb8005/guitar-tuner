// One playing session: owns the audio graph, camera, tracking and the take.
// React only subscribes to coarse state; the scene and meters read the rest
// every frame.

import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import { kitInsert, playDrum, type KitId } from "../composer/audio/drums";
import { demoOnsets, demoPosition } from "./demo";
import { resolveStrikes, strikePoint, zoneFromHits } from "./fuse";
import {
  createLimbs,
  LIMB_IDS,
  pointsFromPose,
  type Limbs,
  type Point,
} from "./limbs";
import { peakToVelocity } from "./onset";
import { createOnsetNode } from "./worklet";
import {
  DEFAULT_LAYOUT,
  loadLayout,
  saveLayout,
  ZONE_IDS,
  ZONES,
  type KitLayout,
  type ZoneId,
} from "./zones";

// Keep in step with the version in package.json
const WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

const TEACH_HITS = 4;
/** Teaching isn't played in time, so it can wait for a clear camera view. */
const TEACH_WAIT = 90;

export type Hit = { t: number; at: number; zone: ZoneId; vel: number };
export type Mode = "idle" | "starting" | "demo" | "live";
export type State = {
  mode: Mode;
  /** What "starting" is waiting for, or what went wrong */
  message: string | null;
  teaching: { zone: ZoneId; hits: number; of: number; step: number } | null;
  /** Transients heard that no limb could explain */
  missed: number;
};

export class CouchSession {
  readonly limbs: Limbs = createLimbs();
  readonly video = document.createElement("video");
  layout: KitLayout = loadLayout();
  aspect = 16 / 9;
  /** Extra ms to wait for the camera before deciding what was hit */
  wait = 20;
  kit: KitId = "metal-kit";
  hits: Hit[] = [];
  state: State = { mode: "idle", message: null, teaching: null, missed: 0 };
  meter: AnalyserNode | null = null;

  private sens = 0.6;
  private vol = 0.8;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private outMeter: AnalyserNode | null = null;
  private inserts = new Map<string, AudioNode>();
  private stream: MediaStream | null = null;
  private mic: MediaStreamAudioSourceNode | null = null;
  private onsets: AudioWorkletNode | null = null;
  private pose: PoseLandmarker | null = null;
  private frameHandle = 0;
  private demoHandle = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private taught: Point[] = [];
  private listeners = new Set<() => void>();
  /** Bumped by stop(), so a start that is still loading knows to give up */
  private run = 0;

  constructor() {
    this.video.muted = true;
    this.video.playsInline = true;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getState = () => this.state;
  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  set sensitivity(v: number) {
    this.sens = v;
    this.onsets?.port.postMessage(v);
  }
  set volume(v: number) {
    this.vol = v;
    if (this.master && this.ctx)
      this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01);
  }

  // ---------- sound ----------

  private async audio(): Promise<AudioContext> {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.vol;
      const glue = ctx.createDynamicsCompressor();
      glue.threshold.value = -14;
      glue.ratio.value = 5;
      glue.attack.value = 0.004;
      glue.release.value = 0.09;
      this.outMeter = ctx.createAnalyser();
      this.outMeter.fftSize = 2048;
      this.master.connect(glue).connect(this.outMeter).connect(ctx.destination);
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
    return this.ctx;
  }

  private channel(zone: ZoneId): AudioNode {
    const key = `${this.kit}:${zone}`;
    let input = this.inserts.get(key);
    if (!input) {
      const ctx = this.ctx!;
      const insert = kitInsert(ctx, this.kit);
      const pan = ctx.createStereoPanner();
      pan.pan.value = ZONES[zone].pan;
      insert.output.connect(pan).connect(this.master!);
      input = insert.input;
      this.inserts.set(key, input);
    }
    return input;
  }

  private play(zone: ZoneId, vel: number, record = true) {
    const ctx = this.ctx;
    if (!ctx) return;
    playDrum(
      ctx,
      this.channel(zone),
      this.kit,
      ZONES[zone].drum,
      ctx.currentTime,
      vel,
    );
    const at = performance.now();
    const start = this.hits[0]?.at ?? at;
    if (record) this.hits.push({ at, t: (at - start) / 1000, zone, vel });
    else this.flash.set(zone, { at, vel });
  }
  /** Taps and teaching light a pad up without joining the take */
  readonly flash = new Map<ZoneId, { at: number; vel: number }>();

  async tap(zone: ZoneId) {
    await this.audio();
    this.play(zone, 0.85, false);
  }

  clearTake() {
    this.hits = [];
    this.set({ missed: 0 });
  }

  // ---------- fusion ----------

  private later(fn: () => void, ms: number) {
    if (ms <= 0) return fn();
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  /** A transient happened at `t` (performance.now() clock). */
  private transient(t: number, vel: number) {
    const teach = this.state.teaching;
    if (teach) {
      this.later(() => this.learn(teach.zone, t), TEACH_WAIT);
      return;
    }
    const elapsed = performance.now() - t;
    this.later(() => {
      const strikes = resolveStrikes(this.limbs, this.layout, t, this.aspect);
      if (!strikes.length) this.set({ missed: this.state.missed + 1 });
      for (const s of strikes) this.play(s.zone, vel * (0.75 + 0.25 * s.score));
    }, this.wait - elapsed);
  }

  // ---------- teaching ----------

  teach(step = 0) {
    this.taught = [];
    const zone = ZONE_IDS[step];
    this.set({
      teaching: zone ? { zone, hits: 0, of: TEACH_HITS, step } : null,
    });
  }
  stopTeaching() {
    this.set({ teaching: null });
  }
  private learn(zone: ZoneId, t: number) {
    const now = this.state.teaching;
    if (!now || now.zone !== zone) return;
    const p = strikePoint(this.limbs, zone, t);
    if (!p) return;
    this.play(zone, 0.8, false);
    this.taught.push(p);
    if (this.taught.length < TEACH_HITS) {
      this.set({ teaching: { ...now, hits: this.taught.length } });
      return;
    }
    this.layout[zone] = zoneFromHits(this.taught, this.aspect);
    saveLayout(this.layout);
    this.teach(now.step + 1);
  }

  moveZone(zone: ZoneId, p: Point) {
    const z = this.layout[zone];
    z.x = Math.max(0.02, Math.min(0.98, p.x));
    z.y = Math.max(0.03, Math.min(0.97, p.y));
  }
  keepLayout() {
    saveLayout(this.layout);
  }
  resetLayout() {
    this.layout = structuredClone(DEFAULT_LAYOUT);
    saveLayout(this.layout);
  }

  // ---------- demo ----------

  async startDemo() {
    this.stop();
    const run = this.run;
    await this.audio();
    if (run !== this.run) return;
    this.meter = this.outMeter;
    this.aspect = 16 / 9;
    this.hits = [];
    this.set({ mode: "demo", message: null, missed: 0 });
    const t0 = performance.now() + 300;
    let last = -1;
    const tick = () => {
      this.demoHandle = requestAnimationFrame(tick);
      const now = performance.now();
      const s = (now - t0) / 1000;
      // Sampled at a steady 60 fps however fast the screen refreshes, and
      // caught up after a stall so a background tab doesn't break tracking
      const from = Math.max(this.demoFrame, Math.floor((s - 0.3) * 60));
      for (let f = from; f / 60 <= s; f++) {
        for (const id of LIMB_IDS)
          this.limbs[id].push(
            t0 + (f / 60) * 1000,
            demoPosition(id, f / 60, this.layout),
          );
        this.demoFrame = f + 1;
      }
      if (s - last > 0.3) last = s - 0.02;
      for (const o of demoOnsets(last, s))
        this.transient(t0 + o.t * 1000, o.vel);
      last = s;
    };
    this.demoFrame = -20;
    tick();
  }
  private demoFrame = 0;

  // ---------- camera and mic ----------

  async startLive() {
    this.stop();
    const run = this.run;
    const stale = () => run !== this.run;
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error("Camera access needs https:// or localhost.");
      const ctx = await this.audio();
      this.set({ mode: "starting", message: "Waiting for camera and mic…" });
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: {
          facingMode: "environment",
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 60 },
        },
      });
      if (stale()) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      if (stale()) return;
      if (this.video.videoWidth)
        this.aspect = this.video.videoWidth / this.video.videoHeight;

      this.set({ message: "Loading the pose model (about 6 MB, once)…" });
      const pose = this.pose ?? (await loadPose());
      this.pose = pose;
      if (stale()) return;

      this.mic = ctx.createMediaStreamSource(stream);
      this.meter = ctx.createAnalyser();
      this.meter.fftSize = 2048;
      this.mic.connect(this.meter);
      const node = await createOnsetNode(ctx, (o) => {
        if (stale()) return;
        const ago = ctx.currentTime - o.frame / o.rate;
        this.transient(
          performance.now() - ago * 1000,
          peakToVelocity(o.peak, this.sens),
        );
      });
      if (stale()) return;
      this.onsets = node;
      node.port.postMessage(this.sens);
      this.mic.connect(node);
      this.hits = [];
      this.set({ mode: "live", message: null, missed: 0 });
      this.watch(pose);
    } catch (e) {
      if (stale()) return;
      this.stop();
      this.set({ message: explain(e) });
    }
  }

  private watch(pose: PoseLandmarker) {
    let last = 0;
    const onFrame = (now: number, meta: VideoFrameCallbackMetadata) => {
      this.frameHandle = this.video.requestVideoFrameCallback(onFrame);
      // captureTime is when the light hit the sensor; without it, assume a
      // typical webcam delay
      const t = meta.captureTime ?? now - 40;
      if (t <= last) return;
      last = t;
      const lm = pose.detectForVideo(this.video, t).landmarks[0];
      if (!lm) return;
      const points = pointsFromPose(lm, this.aspect);
      for (const id of LIMB_IDS) {
        const p = points[id];
        if (p) this.limbs[id].push(t, p);
      }
    };
    this.frameHandle = this.video.requestVideoFrameCallback(onFrame);
  }

  stop() {
    this.run++;
    cancelAnimationFrame(this.demoHandle);
    this.video.cancelVideoFrameCallback?.(this.frameHandle);
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    this.mic?.disconnect();
    this.mic = null;
    this.onsets?.port.close();
    this.onsets = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.meter = null;
    for (const id of LIMB_IDS) this.limbs[id].clear();
    this.set({ mode: "idle", message: null, teaching: null });
  }

  dispose() {
    this.stop();
    this.pose?.close();
    this.pose = null;
    void this.ctx?.close();
    this.ctx = null;
    this.master = null;
    this.outMeter = null;
    this.inserts.clear();
  }
}

async function loadPose(): Promise<PoseLandmarker> {
  const { FilesetResolver, PoseLandmarker } =
    await import("@mediapipe/tasks-vision");
  const files = await FilesetResolver.forVisionTasks(WASM_URL);
  const create = (delegate: "GPU" | "CPU") =>
    PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
    });
  try {
    return await create("GPU");
  } catch {
    return create("CPU");
  }
}

function explain(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError")
    return "Camera or microphone access was blocked. Allow both for this site, then start again.";
  if (name === "NotFoundError")
    return "No camera or microphone was found. Plug one in, or watch the demo.";
  if (name === "NotReadableError")
    return "Another app is using the camera or microphone. Close it, then start again.";
  if (e instanceof Error && e.message.startsWith("Camera access"))
    return e.message;
  console.error(e);
  return "Couldn't load the pose model. Check your connection, then start again.";
}
