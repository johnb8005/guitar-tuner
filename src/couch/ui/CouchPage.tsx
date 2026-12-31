import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";
import type { KitId } from "../../composer/audio/drums";
import { download, drumTakeMidi } from "../../composer/audio/export";
import { Panel, Segmented, Slider } from "../../composer/ui/components";
import { CouchSession } from "../session";
import { ZONE_IDS, ZONES, type ZoneId } from "../zones";
import { drawHistory, Waveform } from "./meters";
import { HitMap, lastHits } from "./scene";

const KITS: { value: KitId; label: string }[] = [
  { value: "metal-kit", label: "Metal" },
  { value: "acoustic-kit", label: "Acoustic" },
  { value: "electro-kit", label: "Electro" },
  { value: "taiko-kit", label: "Taiko" },
];

const button =
  "min-h-10 rounded-lg px-4 text-sm font-medium transition disabled:opacity-40";
const primary = `${button} bg-amber-400 text-zinc-950 hover:bg-amber-300`;
const secondary = `${button} bg-white/[0.07] text-zinc-200 hover:bg-white/[0.12]`;

export function CouchPage() {
  // Created in an effect so the audio and camera never outlive the page
  const [session, setSession] = useState<CouchSession | null>(null);
  useEffect(() => {
    const s = new CouchSession();
    setSession(s);
    return () => s.dispose();
  }, []);
  return session ? <Couch session={session} /> : null;
}

function Couch({ session }: { session: CouchSession }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const [kit, setKit] = useState<KitId>(session.kit);
  const [sensitivity, setSensitivity] = useState(0.6);
  const [wait, setWait] = useState(session.wait);
  const [volume, setVolume] = useState(0.8);
  const [raw, setRaw] = useState(false);

  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const labels = useRef(new Map<ZoneId, HTMLElement>());
  const rows = useRef(new Map<ZoneId, HTMLButtonElement>());
  const map = useRef<HitMap | null>(null);
  const drag = useRef<{ zone: ZoneId; x: number; y: number; moved: boolean }>(
    null,
  );
  const [glError, setGlError] = useState(false);

  // Everything that moves is drawn here, outside React
  useEffect(() => {
    let hitMap: HitMap | null = null;
    try {
      hitMap = new HitMap(canvas.current!, session);
    } catch (e) {
      console.error(e);
      setGlError(true);
    }
    map.current = hitMap;
    const waveform = new Waveform();
    let handle = 0;
    const frame = () => {
      handle = requestAnimationFrame(frame);
      const now = performance.now();
      hitMap?.render(now);
      waveform.draw(wave.current!, session, now);
      stage.current!.style.aspectRatio = String(session.aspect);
      const { hits } = session;
      count.current!.textContent = String(hits.length);
      const s = hits.length ? (now - hits[0]!.at) / 1000 : 0;
      const running = session.state.mode !== "idle";
      clock.current!.textContent = time(running ? s : (hits.at(-1)?.t ?? 0));
      const latest = lastHits(session);
      for (const id of ZONE_IDS) {
        const z = session.layout[id];
        const label = labels.current.get(id);
        if (label) {
          label.style.left = `${z.x * 100}%`;
          label.style.top = `min(${(z.y + z.r * 0.75) * 100}%, calc(100% - 1.5rem))`;
        }
        const row = rows.current.get(id);
        if (!row) continue;
        const hit = latest.get(id);
        const age = hit ? now - hit.at : Infinity;
        drawHistory(row.querySelector("canvas")!, session, id, now);
        const [bar, num] = [
          row.querySelector<HTMLElement>("[data-bar]")!,
          row.querySelector<HTMLElement>("[data-num]")!,
        ];
        const vel = hit?.vel ?? 0;
        bar.style.transform = `scaleX(${vel * Math.exp(-age / 400)})`;
        num.textContent = age < 2500 ? String(Math.round(vel * 127)) : "–";
        row.style.setProperty("--lit", String(Math.exp(-age / 160) * vel));
      }
    };
    frame();
    return () => {
      cancelAnimationFrame(handle);
      hitMap?.dispose();
      map.current = null;
    };
  }, [session]);

  const locate = (e: PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    };
  };
  const onDown = (e: PointerEvent) => {
    const p = locate(e);
    let best: ZoneId | null = null;
    let dist = 1.3;
    for (const id of ZONE_IDS) {
      const z = session.layout[id];
      const d = Math.hypot((p.x - z.x) * session.aspect, p.y - z.y) / z.r;
      if (d < dist) [best, dist] = [id, d];
    }
    if (!best) return;
    stage.current!.setPointerCapture(e.pointerId);
    const z = session.layout[best];
    drag.current = { zone: best, x: z.x - p.x, y: z.y - p.y, moved: false };
    void session.tap(best);
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = locate(e);
    const to = { x: p.x + d.x, y: p.y + d.y };
    const z = session.layout[d.zone];
    // A tap that wobbles a few pixels shouldn't nudge the pad
    if (!d.moved && Math.hypot(to.x - z.x, to.y - z.y) < 0.015) return;
    d.moved = true;
    session.moveZone(d.zone, to);
  };
  const onUp = () => {
    if (drag.current?.moved) session.keepLayout();
    drag.current = null;
  };

  const { mode, message, teaching, missed } = state;
  const live = mode === "live";

  return (
    <main className="mx-auto max-w-[1400px] px-3 py-5 sm:px-5">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Couch kit
          </h1>
          <p className="mt-1 max-w-[60ch] text-sm text-zinc-400">
            Play your couch like a drum kit. The mic hears each hit, the camera
            sees which cushion it was.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {mode === "idle" ? (
            <>
              <button className={primary} onClick={() => session.startLive()}>
                Start camera and mic
              </button>
              <button className={secondary} onClick={() => session.startDemo()}>
                Watch the demo
              </button>
            </>
          ) : (
            <>
              {live && !teaching && (
                <button className={primary} onClick={() => session.teach()}>
                  Teach the pads
                </button>
              )}
              <button className={secondary} onClick={() => session.stop()}>
                Stop
              </button>
            </>
          )}
        </div>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0">
          <div
            ref={stage}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            className="relative mx-auto max-h-[78vh] max-w-full cursor-pointer touch-pan-y overflow-hidden rounded-2xl bg-[#05080f] ring-1 ring-white/[0.07] select-none"
          >
            <canvas
              ref={canvas}
              className="absolute inset-0 size-full"
              aria-label="Hit map of the nine pads"
            />
            {ZONE_IDS.map((id) => (
              <span
                key={id}
                ref={(el) => {
                  if (el) labels.current.set(id, el);
                  else labels.current.delete(id);
                }}
                className="pointer-events-none absolute -translate-x-1/2 rounded bg-zinc-950/75 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap sm:text-xs"
                style={{ color: ZONES[id].color }}
              >
                {ZONES[id].label}
              </span>
            ))}
            {glError && (
              <p className="absolute inset-x-0 top-1/2 text-center text-sm text-zinc-300">
                This browser can't draw the hit map (WebGL is off). Playing
                still works.
              </p>
            )}
          </div>

          <div
            aria-live="polite"
            className="mt-3 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-zinc-400"
          >
            {teaching ? (
              <>
                <p>
                  <b style={{ color: ZONES[teaching.zone].color }}>
                    {ZONES[teaching.zone].label}
                  </b>
                  : {ZONES[teaching.zone].hint},{" "}
                  <span className="tabular-nums">
                    {teaching.of - teaching.hits} more
                  </span>{" "}
                  <span className="text-zinc-500">
                    (pad {teaching.step + 1} of {ZONE_IDS.length})
                  </span>
                </p>
                <div className="flex gap-2">
                  <button
                    className={secondary}
                    onClick={() => session.teach(teaching.step + 1)}
                  >
                    Skip this pad
                  </button>
                  <button
                    className={secondary}
                    onClick={() => session.stopTeaching()}
                  >
                    Finish
                  </button>
                </div>
              </>
            ) : (
              <p>
                {message ??
                  (mode === "live"
                    ? `Teach the pads first, or drag them into place.${missed ? ` ${missed} sounds ignored: no stick or foot was moving.` : ""}`
                    : mode === "demo"
                      ? "A simulated drummer, played through the real hit detection."
                      : "Tap a pad to hear it, drag to move it. Wear headphones when you play, or the mic hears the drums too.")}
              </p>
            )}
          </div>
        </div>

        <Panel
          title="Setup"
          className="order-last min-w-0 lg:order-none lg:col-start-1"
        >
          <div className="grid gap-x-8 gap-y-5 pt-1 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-xs text-zinc-400">Sound</span>
              <Segmented
                label="Drum sound"
                value={kit}
                options={KITS}
                onChange={(v) => {
                  session.kit = v;
                  setKit(v);
                }}
              />
            </div>
            <Slider
              label="Volume"
              value={volume}
              min={0}
              max={1}
              step={0.01}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => {
                session.volume = v;
                setVolume(v);
              }}
            />
            <Slider
              label="Mic sensitivity"
              value={sensitivity}
              min={0}
              max={1}
              step={0.01}
              format={(v) => `${Math.round(v * 100)}%`}
              hint={["Hard hits only", "Light taps"]}
              onChange={(v) => {
                session.sensitivity = v;
                setSensitivity(v);
              }}
            />
            <Slider
              label="Wait for the camera"
              value={wait}
              min={0}
              max={100}
              step={5}
              format={(v) => `${v} ms`}
              hint={["Faster response", "Fewer wrong pads"]}
              onChange={(v) => {
                session.wait = v;
                setWait(v);
              }}
            />
            <label className="flex items-center gap-3 text-sm text-zinc-300">
              <input
                type="checkbox"
                className="toggle"
                checked={raw}
                onChange={(e) => {
                  setRaw(e.target.checked);
                  if (map.current) map.current.raw = e.target.checked;
                }}
              />
              Show the plain camera picture
            </label>
            <button
              className="justify-self-start text-sm text-zinc-400 underline underline-offset-4 hover:text-white"
              onClick={() => session.resetLayout()}
            >
              Reset pad positions
            </button>
          </div>
        </Panel>

        <Panel
          title="Take"
          className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          action={
            <div className="flex gap-1">
              <button
                className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-white"
                onClick={() => session.clearTake()}
              >
                Clear
              </button>
              <button
                className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-white"
                onClick={() => {
                  if (!session.hits.length) return;
                  download(
                    drumTakeMidi(
                      session.hits.map((h) => ({
                        t: h.t,
                        vel: h.vel,
                        note: ZONES[h.zone].note,
                      })),
                    ),
                    "couch-take.mid",
                  );
                }}
              >
                Export MIDI
              </button>
            </div>
          }
        >
          <div className="flex items-baseline justify-between font-mono tabular-nums">
            <span className="text-3xl font-semibold text-white">
              <span ref={count}>0</span>
              <span className="ml-2 font-sans text-sm font-normal text-zinc-400">
                hits
              </span>
            </span>
            <span ref={clock} className="text-xl text-zinc-300">
              0:00.0
            </span>
          </div>
          <canvas ref={wave} className="mt-2 h-20 w-full" aria-hidden />
          <div className="-mx-2 mt-2">
            {ZONE_IDS.map((id) => (
              <button
                key={id}
                ref={(el) => {
                  if (el) rows.current.set(id, el);
                  else rows.current.delete(id);
                }}
                onClick={() => session.tap(id)}
                aria-label={`Play ${ZONES[id].label}`}
                className="relative grid h-10 w-full grid-cols-[5.5rem_minmax(0,1fr)_3.5rem_2rem] items-center gap-2.5 rounded-lg px-2 text-left hover:bg-white/5"
              >
                <span
                  className="absolute inset-0 rounded-lg"
                  style={{
                    background: ZONES[id].color,
                    opacity: "calc(var(--lit, 0) * 0.22)",
                  }}
                />
                <span
                  className="relative text-sm font-medium"
                  style={{ color: ZONES[id].color }}
                >
                  {ZONES[id].label}
                </span>
                <canvas className="relative h-6 w-full" aria-hidden />
                <span className="relative h-1.5 overflow-hidden rounded-full bg-white/10">
                  <span
                    data-bar
                    className="block h-full origin-left rounded-full"
                    style={{
                      background: ZONES[id].color,
                      transform: "scaleX(0)",
                    }}
                  />
                </span>
                <span
                  data-num
                  className="relative text-right font-mono text-xs text-zinc-300 tabular-nums"
                >
                  –
                </span>
              </button>
            ))}
          </div>
        </Panel>
      </div>
    </main>
  );
}

function time(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}
