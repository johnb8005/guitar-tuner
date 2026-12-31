// The nine pieces of the couch kit and where they sit in the camera image.
// Positions are normalised image coordinates (0..1, y down).

import type { DrumId } from "../composer/generate";

export const ZONE_IDS = [
  "kickL",
  "kickR",
  "snare",
  "tomHigh",
  "tomLow",
  "hat",
  "ride",
  "crash1",
  "crash2",
] as const;
export type ZoneId = (typeof ZONE_IDS)[number];

export type ZoneMeta = {
  label: string;
  color: string;
  drum: DrumId;
  /** General MIDI percussion note */
  note: number;
  pan: number;
  kind: "pedal" | "drum" | "cymbal";
  /** Where to put it on the couch, shown while teaching */
  hint: string;
};

export const ZONES: Record<ZoneId, ZoneMeta> = {
  kickL: {
    label: "Left kick",
    color: "#a78bfa",
    drum: "kick",
    note: 35,
    pan: -0.08,
    kind: "pedal",
    hint: "stomp your left foot",
  },
  kickR: {
    label: "Right kick",
    color: "#38bdf8",
    drum: "kick",
    note: 36,
    pan: 0.08,
    kind: "pedal",
    hint: "stomp your right foot",
  },
  snare: {
    label: "Snare",
    color: "#fbbf24",
    drum: "snare",
    note: 38,
    pan: 0,
    kind: "drum",
    hint: "hit the seat right in front of you",
  },
  tomHigh: {
    label: "Rack tom",
    color: "#34d399",
    drum: "tomHigh",
    note: 50,
    pan: -0.25,
    kind: "drum",
    hint: "hit a back cushion, in the middle",
  },
  tomLow: {
    label: "Floor tom",
    color: "#818cf8",
    drum: "tomLow",
    note: 45,
    pan: 0.35,
    kind: "drum",
    hint: "hit the seat further along",
  },
  hat: {
    label: "Hi-hat",
    color: "#fb923c",
    drum: "hatClosed",
    note: 42,
    pan: -0.4,
    kind: "cymbal",
    hint: "hit the cushion nearest your left side",
  },
  ride: {
    label: "Ride",
    color: "#f472b6",
    drum: "ride",
    note: 51,
    pan: 0.45,
    kind: "cymbal",
    hint: "hit the armrest or a cushion on it",
  },
  crash1: {
    label: "Crash 1",
    color: "#f87171",
    drum: "crash",
    note: 49,
    pan: -0.55,
    kind: "cymbal",
    hint: "hit the top edge of the backrest, near side",
  },
  crash2: {
    label: "Crash 2",
    color: "#facc15",
    drum: "crash",
    note: 57,
    pan: 0.6,
    kind: "cymbal",
    hint: "hit the top edge of the backrest, far side",
  },
};

export type Zone = { x: number; y: number; r: number };
export type KitLayout = Record<ZoneId, Zone>;

export const DEFAULT_LAYOUT: KitLayout = {
  kickL: { x: 0.31, y: 0.83, r: 0.06 },
  kickR: { x: 0.45, y: 0.9, r: 0.06 },
  snare: { x: 0.43, y: 0.6, r: 0.07 },
  tomHigh: { x: 0.47, y: 0.33, r: 0.065 },
  tomLow: { x: 0.62, y: 0.46, r: 0.075 },
  hat: { x: 0.27, y: 0.4, r: 0.065 },
  ride: { x: 0.76, y: 0.62, r: 0.08 },
  crash1: { x: 0.35, y: 0.15, r: 0.065 },
  crash2: { x: 0.72, y: 0.22, r: 0.07 },
};

const STORAGE_KEY = "couch-kit-layout-v1";

export function loadLayout(): KitLayout {
  const layout = structuredClone(DEFAULT_LAYOUT);
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    for (const id of ZONE_IDS) {
      const z = saved?.[id];
      if ([z?.x, z?.y, z?.r].every(Number.isFinite))
        layout[id] = { x: z.x, y: z.y, r: z.r };
    }
  } catch {
    // Storage blocked or corrupt: keep the defaults
  }
  return layout;
}

export function saveLayout(layout: KitLayout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage blocked: the layout lasts until the page closes
  }
}
