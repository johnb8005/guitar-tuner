// Runs OnsetDetector on the audio thread. The worklet source is built from the
// class itself, so no extra file has to be served next to the bundle.

import { OnsetDetector, type Onset } from "./onset";

export type OnsetMessage = Onset & { rate: number; frame: number };

const source = () => `
const Detector = ${OnsetDetector.toString()};
registerProcessor("couch-onset", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.d = new Detector(sampleRate);
    this.start = -1;
    this.port.onmessage = (e) => { this.d.sensitivity = e.data; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.start < 0) this.start = currentFrame;
    for (const o of this.d.process(ch))
      this.port.postMessage({ at: o.at, peak: o.peak, frame: this.start + o.at, rate: sampleRate });
    return true;
  }
});`;

const loaded = new WeakSet<AudioContext>();

export async function createOnsetNode(
  ctx: AudioContext,
  onOnset: (o: OnsetMessage) => void,
): Promise<AudioWorkletNode> {
  if (!loaded.has(ctx)) {
    const url = URL.createObjectURL(
      new Blob([source()], { type: "text/javascript" }),
    );
    try {
      await ctx.audioWorklet.addModule(url);
      loaded.add(ctx);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const node = new AudioWorkletNode(ctx, "couch-onset", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
  });
  node.port.onmessage = (e: MessageEvent<OnsetMessage>) => onOnset(e.data);
  return node;
}
