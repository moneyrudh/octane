// The little vector and rotation arithmetic the game runtime needs. It is written out here,
// and not taken from Three.js, because the runtime is bundled into the sandbox as text and
// should carry as little as it can. Rotations follow the scene document: Euler angles in
// degrees, applied about X, then Y, then Z.

export type V3 = [number, number, number];
/** A rotation as x, y, z, w. */
export type Quat = [number, number, number, number];

const RAD = Math.PI / 180;

export function quatFromEuler([x, y, z]: Readonly<V3>): Quat {
  const [c1, c2, c3] = [Math.cos((x * RAD) / 2), Math.cos((y * RAD) / 2), Math.cos((z * RAD) / 2)];
  const [s1, s2, s3] = [Math.sin((x * RAD) / 2), Math.sin((y * RAD) / 2), Math.sin((z * RAD) / 2)];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

export function eulerFromQuat([x, y, z, w]: Readonly<Quat>): V3 {
  // The entries of the rotation matrix that the angles are read from.
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m23 = 2 * (y * z - x * w);
  const m32 = 2 * (y * z + x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const sinY = Math.max(-1, Math.min(1, m13));
  // Looking straight along X the other two angles turn about the same line, so one of them is taken as zero.
  const [ex, ez] = Math.abs(sinY) < 0.9999999 ? [Math.atan2(-m23, m33), Math.atan2(-m12, m11)] : [Math.atan2(m32, m22), 0];
  return [tidy(ex / RAD), tidy(Math.asin(sinY) / RAD), tidy(ez / RAD)];
}

export function multiply([ax, ay, az, aw]: Readonly<Quat>, [bx, by, bz, bw]: Readonly<Quat>): Quat {
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

export function rotate([x, y, z]: Readonly<V3>, [qx, qy, qz, qw]: Readonly<Quat>): V3 {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
}

/** The rotation that turns an object's forward (-Z) to face along `direction`, keeping it upright. */
export function lookAlong(direction: Readonly<V3>): Quat {
  const length = Math.hypot(...direction);
  if (length < 1e-9) return [0, 0, 0, 1];
  const [x, y, z] = [direction[0] / length, direction[1] / length, direction[2] / length];
  const yaw = Math.atan2(-x, -z) / RAD;
  const pitch = Math.asin(Math.max(-1, Math.min(1, y))) / RAD;
  // Turn to the side first, then tip up or down about the object's own X axis.
  return multiply(quatFromEuler([0, yaw, 0]), quatFromEuler([pitch, 0, 0]));
}

export const add = (a: Readonly<V3>, b: Readonly<V3>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a: Readonly<V3>, b: Readonly<V3>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scaled = (a: Readonly<V3>, b: Readonly<V3>): V3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
export const distance = (a: Readonly<V3>, b: Readonly<V3>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Rounds away the noise that turning an angle into a rotation and back leaves behind, so 90 reads as 90. */
function tidy(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}
