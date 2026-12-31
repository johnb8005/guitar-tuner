// three.js hit map: the camera as a blueprint, with the kit glowing on top.
// World units are image heights: x 0..aspect, y 0..1 (up).

import * as THREE from "three";
import { LIMB_IDS } from "../limbs";
import type { CouchSession } from "../session";
import { ZONE_IDS, ZONES, type ZoneId } from "../zones";

const TILT = -1.12;
const TRAIL = 8;

type Pad = {
  root: THREE.Group;
  glow: THREE.Sprite;
  ripple: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  face: THREE.MeshBasicMaterial;
  lines: THREE.Material[];
};

const additive = {
  transparent: true,
  depthWrite: false,
  depthTest: false,
  blending: THREE.AdditiveBlending,
} as const;

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(255,255,255,0.9)");
  r.addColorStop(0.35, "rgba(255,255,255,0.28)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function buildPad(id: ZoneId, map: THREE.Texture): Pad {
  const meta = ZONES[id];
  const color = new THREE.Color(meta.color);
  const root = new THREE.Group();
  const tilted = new THREE.Group();
  tilted.rotation.x = TILT;
  root.add(tilted);

  const lines: THREE.Material[] = [];
  const ring = (radius: number, tube: number, z: number, opacity: number) => {
    const mat = new THREE.MeshBasicMaterial({ color, ...additive, opacity });
    mat.userData.base = opacity;
    const m = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 8, 64), mat);
    m.position.z = z;
    tilted.add(m);
    lines.push(mat);
  };
  const face = new THREE.MeshBasicMaterial({
    color,
    ...additive,
    opacity: 0.1,
  });
  tilted.add(new THREE.Mesh(new THREE.CircleGeometry(1, 48), face));

  // Unit-sized; scaled by the zone radius every frame
  ring(1, 0.035, 0, 0.95);
  if (meta.kind === "cymbal") {
    ring(0.68, 0.012, 0.05, 0.35);
    ring(0.24, 0.03, 0.14, 0.8);
  } else {
    const depth = meta.kind === "pedal" ? 0.28 : 0.75;
    ring(1, 0.02, -depth, 0.5);
    ring(0.55, 0.012, 0, 0.3);
    const pts: number[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const [x, y] = [Math.cos(a), Math.sin(a)];
      pts.push(x, y, 0, x, y, -depth);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({
      color,
      ...additive,
      opacity: 0.4,
    });
    mat.userData.base = 0.4;
    lines.push(mat);
    tilted.add(new THREE.LineSegments(geo, mat));
  }

  const ripple = new THREE.Mesh(
    new THREE.TorusGeometry(1, 0.025, 8, 64),
    new THREE.MeshBasicMaterial({ color, ...additive, opacity: 0 }),
  );
  tilted.add(ripple);
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({ map, color, ...additive, opacity: 0.2 }),
  );
  root.add(glow);
  return { root, glow, ripple, face, lines };
}

/** Line-drawn couch for the demo, when there is no camera picture. */
function buildCouch() {
  const g = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.55,
  });
  const box = (
    [w, h, d]: [number, number, number],
    [x, y, z]: [number, number, number],
  ) => {
    const solid = new THREE.BoxGeometry(w, h, d);
    const m = new THREE.LineSegments(new THREE.EdgesGeometry(solid), mat);
    m.position.set(x, y, z);
    solid.dispose();
    g.add(m);
  };
  box([1.5, 0.16, 0.6], [0, 0, 0]);
  box([1.5, 0.5, 0.16], [0, 0.17, -0.38]);
  box([0.16, 0.34, 0.76], [-0.83, 0.09, -0.08]);
  box([0.16, 0.34, 0.76], [0.83, 0.09, -0.08]);
  for (const x of [-0.5, 0, 0.5]) {
    box([0.48, 0.08, 0.56], [x, 0.12, 0]);
    box([0.46, 0.3, 0.1], [x, 0.32, -0.24]);
  }
  g.rotation.set(0.5, -0.42, 0);
  return g;
}

const blueprint = {
  vertexShader: `varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  // Sobel edges in light blue over a darkened, blue-tinted picture
  fragmentShader: `uniform sampler2D map; uniform vec2 texel; uniform float raw; varying vec2 vUv;
float l(vec2 o) { return dot(texture2D(map, vUv + o * texel).rgb, vec3(0.299, 0.587, 0.114)); }
void main() {
  float tl = l(vec2(-1., 1.)), t = l(vec2(0., 1.)), tr = l(vec2(1., 1.));
  float ml = l(vec2(-1., 0.)), mr = l(vec2(1., 0.));
  float bl = l(vec2(-1., -1.)), b = l(vec2(0., -1.)), br = l(vec2(1., -1.));
  float gx = tr + 2. * mr + br - tl - 2. * ml - bl;
  float gy = tl + 2. * t + tr - bl - 2. * b - br;
  float e = smoothstep(0.12, 0.7, length(vec2(gx, gy)));
  vec3 c = texture2D(map, vUv).rgb;
  float g = dot(c, vec3(0.299, 0.587, 0.114));
  vec3 plan = vec3(0.02, 0.035, 0.07) + g * vec3(0.09, 0.15, 0.24) + e * vec3(0.25, 0.5, 0.7);
  gl_FragColor = vec4(mix(plan, c * 0.75, raw), 1.0);
}`,
};

export class HitMap {
  /** Show the plain camera picture instead of the blueprint */
  raw = false;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(0, 1, 1, 0, -10, 10);
  private pads = {} as Record<ZoneId, Pad>;
  private map = glowTexture();
  private couch = buildCouch();
  private feed: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private texture: THREE.VideoTexture;
  private tips: { dot: THREE.Sprite; line: THREE.Line; pos: Float32Array }[];
  private width = 0;
  private height = 0;

  constructor(
    canvas: HTMLCanvasElement,
    private session: CouchSession,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));

    this.texture = new THREE.VideoTexture(session.video);
    this.feed = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        ...blueprint,
        uniforms: {
          map: { value: this.texture },
          texel: { value: new THREE.Vector2(1 / 640, 1 / 360) },
          raw: { value: 0 },
        },
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.feed.renderOrder = -2;
    this.couch.renderOrder = -1;
    this.scene.add(this.feed, this.couch);
    for (const id of ZONE_IDS) {
      this.pads[id] = buildPad(id, this.map);
      this.scene.add(this.pads[id].root);
    }
    this.tips = LIMB_IDS.map(() => {
      const dot = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.map, ...additive }),
      );
      dot.scale.setScalar(0.07);
      const pos = new Float32Array(TRAIL * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({
          color: 0xffffff,
          ...additive,
          opacity: 0.5,
        }),
      );
      line.frustumCulled = false;
      this.scene.add(dot, line);
      return { dot, line, pos };
    });
  }

  render(now: number) {
    const { session, renderer, camera } = this;
    const canvas = renderer.domElement;
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    if (w !== this.width || h !== this.height) {
      renderer.setSize(w, h, false);
      [this.width, this.height] = [w, h];
    }
    const aspect = session.aspect;
    if (camera.right !== aspect) {
      camera.right = aspect;
      camera.updateProjectionMatrix();
    }

    const hasVideo =
      !!session.video.srcObject &&
      session.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    this.feed.visible = hasVideo;
    this.couch.visible = !hasVideo;
    this.feed.scale.set(aspect, 1, 1);
    this.feed.position.set(aspect / 2, 0.5, -5);
    const u = this.feed.material.uniforms;
    u.raw!.value = this.raw ? 1 : 0;
    if (hasVideo)
      u.texel!.value.set(
        1 / session.video.videoWidth,
        1 / session.video.videoHeight,
      );
    this.couch.position.set(aspect * 0.52, 0.47, -4);
    this.couch.scale.setScalar(0.72);

    const latest = lastHits(session);
    const target = session.state.teaching?.zone;
    for (const id of ZONE_IDS) {
      const pad = this.pads[id];
      const z = session.layout[id];
      pad.root.position.set(z.x * aspect, 1 - z.y, 0);
      pad.root.scale.setScalar(z.r);
      const hit = latest.get(id);
      const age = hit ? (now - hit.at) / 1000 : 9;
      const v = hit?.vel ?? 0;
      const e = v * Math.exp(-age / 0.13);
      const pulse = target === id ? 0.45 + 0.35 * Math.sin(now / 160) : 0;
      const dim = target && target !== id ? 0.3 : 1;
      const lit = Math.max(e, pulse);
      pad.face.opacity = (0.08 + lit * 0.55) * dim;
      for (const m of pad.lines) m.opacity = m.userData.base * dim;
      pad.glow.scale.setScalar(3 + lit * 3);
      pad.glow.material.opacity = (0.16 + lit * 0.84) * dim;
      const spread = Math.min(1, age / 0.35);
      pad.ripple.scale.setScalar(1 + spread * 0.9);
      pad.ripple.material.opacity = v * (1 - spread) * 0.8;
    }

    LIMB_IDS.forEach((id, i) => {
      const { dot, line, pos } = this.tips[i]!;
      const s = session.limbs[id].latest();
      const show = !!s && now - s.t < 400;
      dot.visible = line.visible = show;
      if (!s || !show) return;
      dot.position.set(s.x * aspect, 1 - s.y, 1);
      const trail = session.limbs[id].trail();
      for (let k = 0; k < TRAIL; k++) {
        const p = trail[Math.min(k, trail.length - 1)]!;
        pos.set([p.x * aspect, 1 - p.y, 1], k * 3);
      }
      line.geometry.getAttribute("position").needsUpdate = true;
    });
    renderer.render(this.scene, camera);
  }

  dispose() {
    this.scene.traverse((o) => {
      const m = o as Partial<THREE.Mesh>;
      m.geometry?.dispose();
      if (m.material) for (const mat of [m.material].flat()) mat.dispose();
    });
    this.map.dispose();
    this.texture.dispose();
    this.renderer.dispose();
  }
}

/** Most recent hit (or tap) per zone. */
export function lastHits(session: CouchSession) {
  const out = new Map(session.flash);
  // Only recent hits matter, and a take can be thousands long
  for (const h of session.hits.slice(-40)) {
    const seen = out.get(h.zone);
    if (!seen || seen.at < h.at) out.set(h.zone, h);
  }
  return out;
}
