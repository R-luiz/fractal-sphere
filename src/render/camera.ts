import type { AppState, Camera } from '../state';

export type Vec3 = [number, number, number];

/**
 * World-space unit forward / right / up vectors of the camera: the columns of Ry(yaw) * Rx(pitch)
 * applied to camera-space -Z, +X and +Y. Positive pitch looks toward +Y, positive yaw toward -X.
 */
export function cameraBasis(camera: Camera, out: { forward: Vec3; right: Vec3; up: Vec3 } = {
  forward: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0],
}): typeof out {
  const cy = Math.cos(camera.yaw);
  const sy = Math.sin(camera.yaw);
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  out.forward[0] = -sy * cp;
  out.forward[1] = sp;
  out.forward[2] = -cy * cp;
  out.right[0] = cy;
  out.right[1] = 0;
  out.right[2] = -sy;
  out.up[0] = sy * sp;
  out.up[1] = cp;
  out.up[2] = cy * sp;
  return out;
}

/** Unit world-space direction of the view ray through NDC (nx, ny), ny up; aspect = width / height. */
export function viewDirection(camera: Camera, nx: number, ny: number, aspect: number): Vec3 {
  const { forward, right, up } = cameraBasis(camera);
  const tanHalfFov = Math.tan(camera.fov / 2);
  const x = nx * aspect * tanHalfFov;
  const y = ny * tanHalfFov;
  const dx = right[0] * x + up[0] * y + forward[0];
  const dy = right[1] * x + up[1] * y + forward[1];
  const dz = right[2] * x + up[2] * y + forward[2];
  const length = Math.hypot(dx, dy, dz);
  return [dx / length, dy / length, dz / length];
}

/**
 * Point where the ray from `origin` (inside the unit sphere) along the unit vector `dir` meets the
 * sphere: the positive root of s^2 + 2 (origin . dir) s + |origin|^2 - 1 = 0, in the form that
 * avoids cancellation.
 */
export function unitSphereExit(origin: Vec3, dir: Vec3, out: Vec3 = [0, 0, 0]): Vec3 {
  const b = origin[0] * dir[0] + origin[1] * dir[1] + origin[2] * dir[2];
  const c = origin[0] * origin[0] + origin[1] * origin[1] + origin[2] * origin[2] - 1;
  const q = Math.sqrt(b * b - c);
  const s = b <= 0 ? q - b : -c / (b + q);
  out[0] = origin[0] + s * dir[0];
  out[1] = origin[1] + s * dir[1];
  out[2] = origin[2] + s * dir[2];
  return out;
}

/** Longitude atan2(x, -z) in (-PI, PI] and latitude asin(y) of a point of the unit sphere. */
export function directionToLonLat(d: Vec3, out: [number, number] = [0, 0]): [number, number] {
  out[0] = Math.atan2(d[0], -d[2]);
  out[1] = Math.asin(Math.min(1, Math.max(-1, d[1])));
  return out;
}

/** Image coordinates in [0, 1] of a longitude / latitude: u grows eastward, v grows southward. */
export function lonLatToUv(lon: number, lat: number): [number, number] {
  return [lon / (2 * Math.PI) + 0.5, 0.5 - lat / Math.PI];
}

/** Plane pixel (px, py) seen at a screen point, for either mode. nx, ny are NDC in [-1, 1], ny up. */
export function screenToPlanePixel(state: AppState, nx: number, ny: number, aspect: number): [number, number] {
  const { plane } = state;
  if (state.mode === 'flat') return [(nx * 0.5 + 0.5) * plane.width, (0.5 - ny * 0.5) * plane.height];
  const hit = unitSphereExit(state.camera.position, viewDirection(state.camera, nx, ny, aspect));
  const [lon, lat] = directionToLonLat(hit);
  const [u, v] = lonLatToUv(lon, lat);
  return [u * plane.width, v * plane.height];
}
