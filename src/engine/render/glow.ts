// The glow around objects that were just added, changed or removed. See effects.ts for when.
//
// It is drawn the way the selection outline is (outline.ts): the glowing meshes alone are
// drawn into an off-screen image, then a shader paints color around them. Here each object
// has its own brightness, since each fades in its own time, so the image holds a brightness
// per object (in red) and whether it is leaving (in green), instead of plain white.

import {
  Color,
  MeshBasicMaterial,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type Mesh,
  type Scene as ThreeScene,
  type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import type { Glow } from "./effects";

const GLOW_LAYER = 2;

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uMask;
  uniform vec2 uPixel;
  uniform vec3 uColor;
  uniform vec3 uPale;
  uniform float uWidth;
  varying vec2 vUv;

  void main() {
    vec2 inside = texture2D(uMask, vUv).rg;
    // Look around in 8 directions at three distances. The nearer the object, the brighter:
    // that is what makes this a glow and not a line.
    vec2 nearby = vec2(0.0);
    for (int i = 0; i < 8; i++) {
      float angle = float(i) * 0.7853981634;
      vec2 step = vec2(cos(angle), sin(angle)) * uPixel * uWidth;
      vec2 far = texture2D(uMask, vUv + step).rg;
      vec2 mid = texture2D(uMask, vUv + step * 0.6).rg;
      vec2 near = texture2D(uMask, vUv + step * 0.25).rg;
      nearby = max(nearby, vec2(far.r * 0.35, far.g));
      nearby = max(nearby, vec2(mid.r * 0.7, mid.g));
      nearby = max(nearby, near);
    }
    float edge = nearby.r * (1.0 - step(0.004, inside.r));
    if (edge < 0.01) discard;
    gl_FragColor = vec4(mix(uColor, uPale, step(0.5, nearby.g)), edge);
    #include <colorspace_fragment>
  }
`;

export class ChangeGlow {
  private readonly mask = new WebGLRenderTarget(1, 1, { samples: 4 });
  private readonly quad: FullScreenQuad;
  private readonly uniforms = {
    uMask: { value: this.mask.texture },
    uPixel: { value: new Vector2(1, 1) },
    uColor: { value: new Color() },
    uPale: { value: new Color() },
    uWidth: { value: 5 },
  };
  /** One flat material per glow drawn at once, kept from frame to frame. */
  private readonly materials: MeshBasicMaterial[] = [];
  private readonly black = new Color(0, 0, 0);
  private readonly savedClearColor = new Color();

  /** @param color the glow of what was added or changed. @param pale the glow of what is leaving. */
  constructor(color: string, pale = "#eeeff2") {
    this.uniforms.uColor.value.set(color);
    this.uniforms.uPale.value.set(pale);
    this.quad = new FullScreenQuad(
      new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: this.uniforms, transparent: true, depthTest: false, depthWrite: false }),
    );
  }

  /** @param width, height the size of the canvas in CSS pixels. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.mask.setSize(Math.max(1, Math.round(width * pixelRatio)), Math.max(1, Math.round(height * pixelRatio)));
    this.uniforms.uPixel.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
  }

  /** Draws the glows over what the renderer has already drawn this frame. */
  render(renderer: WebGLRenderer, scene: ThreeScene, camera: Camera, glows: readonly Glow[]): void {
    if (glows.length === 0) return;

    // Each glowing mesh is drawn in a flat color that says how bright its glow is.
    // A mesh can be in two glows at once, its own and that of the group it is in. It is drawn
    // for the first only: taking its material a second time would lose the one to give back.
    const swapped: [Mesh, Material | Material[]][] = [];
    const taken = new Set<Mesh>();
    glows.forEach((glow, index) => {
      const material = (this.materials[index] ??= new MeshBasicMaterial({ toneMapped: false }));
      material.color.setRGB(glow.strength, glow.pale ? 1 : 0, 0);
      for (const mesh of glow.meshes) {
        if (taken.has(mesh)) continue;
        taken.add(mesh);
        swapped.push([mesh, mesh.material]);
        mesh.material = material;
        mesh.layers.enable(GLOW_LAYER);
      }
    });

    const { background } = scene;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClearColor);
    const autoClear = renderer.autoClear;
    const shadowsUpdate = renderer.shadowMap.autoUpdate;

    renderer.shadowMap.autoUpdate = false;
    scene.background = null;
    camera.layers.set(GLOW_LAYER);
    renderer.setRenderTarget(this.mask);
    renderer.setClearColor(this.black, 0);
    renderer.clear();
    renderer.render(scene, camera);

    camera.layers.set(0);
    scene.background = background;
    renderer.shadowMap.autoUpdate = shadowsUpdate;
    for (const [mesh, material] of swapped) {
      mesh.material = material;
      mesh.layers.disable(GLOW_LAYER);
    }
    renderer.setRenderTarget(null);
    renderer.setClearColor(this.savedClearColor, clearAlpha);
    renderer.autoClear = false;
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.mask.dispose();
    for (const material of this.materials) material.dispose();
    this.quad.material.dispose();
    this.quad.dispose();
  }
}
