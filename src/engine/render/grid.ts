// The ground grid in the editor viewport: lines every unit and stronger lines every ten, with
// the X axis in red and the Z axis in blue. It is one flat square drawn by a small shader, so
// the lines stay one pixel wide at any distance and fade out instead of ending at an edge.

import { Color, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial, type Camera, type Vector3 } from "three";

const VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uLine;
  uniform vec3 uAxisX;
  uniform vec3 uAxisZ;
  uniform float uReach;
  varying vec3 vWorld;

  // 1 on a grid line, falling to 0 one pixel away from it.
  float lines(vec2 point, float spacing) {
    vec2 cell = point / spacing;
    vec2 pixel = fwidth(cell);
    vec2 toLine = abs(fract(cell - 0.5) - 0.5) / pixel;
    // Where cells are smaller than a few pixels the lines would merge into a grey haze; fade them first.
    float crowding = 1.0 - smoothstep(0.15, 0.5, max(pixel.x, pixel.y));
    return (1.0 - min(min(toLine.x, toLine.y), 1.0)) * crowding;
  }

  void main() {
    vec2 point = vWorld.xz;
    float alpha = max(lines(point, 1.0) * 0.16, lines(point, 10.0) * 0.34);
    vec3 color = uLine;

    vec2 pixel = fwidth(point);
    float onAxisX = 1.0 - min(abs(point.y) / pixel.y, 1.0); // the X axis is the line z = 0
    float onAxisZ = 1.0 - min(abs(point.x) / pixel.x, 1.0);
    if (onAxisX > 0.0) { color = mix(color, uAxisX, onAxisX); alpha = max(alpha, onAxisX * 0.75); }
    if (onAxisZ > 0.0) { color = mix(color, uAxisZ, onAxisZ); alpha = max(alpha, onAxisZ * 0.75); }

    float distanceFromEye = distance(cameraPosition, vWorld);
    alpha *= 1.0 - smoothstep(uReach * 0.35, uReach, distanceFromEye);
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

const SIZE = 4000;

export class Grid extends Mesh<PlaneGeometry, ShaderMaterial> {
  constructor() {
    const material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uLine: { value: new Color("#ffffff") },
        uAxisX: { value: new Color("#e5484d") },
        uAxisZ: { value: new Color("#3d8bfd") },
        uReach: { value: 100 },
      },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      // A floor at height zero lies exactly in the grid's plane. Without a nudge towards the
      // eye, which of the two wins a pixel is down to rounding, and the lines flicker in patches.
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    super(new PlaneGeometry(SIZE, SIZE).rotateX(-Math.PI / 2), material);
    this.name = "grid";
    this.frustumCulled = false;
    this.renderOrder = -1;
    this.raycast = () => {}; // never the answer to "what did I click on?"
  }

  /** Keeps the grid under the camera and makes it reach further the further the camera is from its focus. */
  follow(camera: Camera, focus: Vector3): void {
    this.position.set(Math.round(camera.position.x / 10) * 10, 0, Math.round(camera.position.z / 10) * 10);
    this.material.uniforms.uReach!.value = Math.max(60, camera.position.distanceTo(focus) * 8);
  }

  override dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    super.dispose();
  }
}
