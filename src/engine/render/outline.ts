// The outline around selected objects in the editor viewport.
//
// It is drawn in two steps after the normal picture. First the selected meshes alone are
// drawn in flat white into an off-screen image, the mask. Then a shader paints the accent
// color on every pixel that is just outside the white. The result is a clean silhouette
// that does not depend on how many triangles an object has, and that shows through whatever
// stands in front of it, so a selected object can always be found.

import {
  Color,
  MeshBasicMaterial,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Mesh,
  type Scene as ThreeScene,
  type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/** Selected meshes are also put on this layer, so the mask pass can draw them and nothing else. */
const MASK_LAYER = 1;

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
  uniform float uWidth;
  varying vec2 vUv;

  void main() {
    float inside = texture2D(uMask, vUv).r;
    // Look around in 8 directions at two distances. Any white nearby means this pixel is
    // within the outline's width of a selected object.
    float nearby = 0.0;
    for (int i = 0; i < 8; i++) {
      float angle = float(i) * 0.7853981634;
      vec2 step = vec2(cos(angle), sin(angle)) * uPixel * uWidth;
      nearby = max(nearby, texture2D(uMask, vUv + step).r);
      nearby = max(nearby, texture2D(uMask, vUv + step * 0.5).r);
    }
    float edge = nearby * (1.0 - inside);
    if (edge < 0.01) discard;
    gl_FragColor = vec4(uColor, edge);
    #include <colorspace_fragment>
  }
`;

export class SelectionOutline {
  private meshes: Mesh[] = [];
  private readonly mask = new WebGLRenderTarget(1, 1, { samples: 4 });
  private readonly white = new MeshBasicMaterial({ color: "#ffffff" });
  private readonly quad: FullScreenQuad;
  private readonly uniforms = {
    uMask: { value: this.mask.texture },
    uPixel: { value: new Vector2(1, 1) },
    uColor: { value: new Color() },
    uWidth: { value: 2 },
  };
  private readonly black = new Color(0, 0, 0);
  private readonly savedClearColor = new Color();

  /** @param color the outline's color. @param width its width in CSS pixels. */
  constructor(color: string, width = 2) {
    this.uniforms.uColor.value.set(color);
    this.uniforms.uWidth.value = width;
    this.quad = new FullScreenQuad(
      new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: this.uniforms, transparent: true, depthTest: false, depthWrite: false }),
    );
  }

  /** Sets which meshes are outlined. */
  setMeshes(meshes: Mesh[]): void {
    for (const mesh of this.meshes) mesh.layers.disable(MASK_LAYER);
    for (const mesh of meshes) mesh.layers.enable(MASK_LAYER);
    this.meshes = meshes;
  }

  /** @param width, height the size of the canvas in CSS pixels. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.mask.setSize(Math.max(1, Math.round(width * pixelRatio)), Math.max(1, Math.round(height * pixelRatio)));
    this.uniforms.uPixel.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
  }

  /** Draws the outline over what the renderer has already drawn this frame. */
  render(renderer: WebGLRenderer, scene: ThreeScene, camera: Camera): void {
    if (this.meshes.length === 0) return;

    const { background, overrideMaterial } = scene;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClearColor);
    const autoClear = renderer.autoClear;
    const shadowsUpdate = renderer.shadowMap.autoUpdate;

    // The mask needs no shadows, and redrawing them here would only waste the frame.
    renderer.shadowMap.autoUpdate = false;
    scene.background = null;
    scene.overrideMaterial = this.white;
    camera.layers.set(MASK_LAYER);
    renderer.setRenderTarget(this.mask);
    renderer.setClearColor(this.black, 0);
    renderer.clear();
    renderer.render(scene, camera);

    camera.layers.set(0);
    scene.background = background;
    scene.overrideMaterial = overrideMaterial;
    renderer.shadowMap.autoUpdate = shadowsUpdate;
    renderer.setRenderTarget(null);
    renderer.setClearColor(this.savedClearColor, clearAlpha);
    renderer.autoClear = false;
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.setMeshes([]);
    this.mask.dispose();
    this.white.dispose();
    this.quad.material.dispose();
    this.quad.dispose();
  }
}
