import type { Projection, SpaceCamera } from "../../lib/camera";
import type { Point } from "../../lib/layout";

/** Points closer than this to the camera plane are behind it (same as SpaceCamera). */
export const NEAR_PLANE = 30;

/** A screen point written in place by `polygonInto`. */
export type ScreenXY = { x: number; y: number };

/**
 * The camera's projection, computed once per frame and applied without allocating:
 * the same maths as `SpaceCamera.project` / `polygon`, but writing into objects the
 * caller reuses. `update(camera)` must run after the camera moves and before use.
 */
export class FrameProjector {
  width = 1;
  height = 1;
  focal = 1;
  private px = 0;
  private py = 0;
  private pz = 0;
  private rx = 1;
  private rz = 0;
  private ux = 0;
  private uy = 1;
  private uz = 0;
  private fx = 0;
  private fy = 0;
  private fz = -1;
  private readonly clipX: number[] = [];
  private readonly clipY: number[] = [];
  private readonly clipZ: number[] = [];

  update(cam: SpaceCamera): this {
    const { x, y, z, yaw, pitch, distance } = cam.current;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    this.px = x + distance * cp * sy;
    this.py = y + distance * sp;
    this.pz = z + distance * cp * cy;
    this.fx = -cp * sy;
    this.fy = -sp;
    this.fz = -cp * cy;
    this.rx = cy;
    this.rz = -sy;
    this.ux = -sy * sp;
    this.uy = cp;
    this.uz = -cy * sp;
    this.width = cam.width;
    this.height = cam.height;
    this.focal = cam.focal;
    return this;
  }

  /** Camera-space depth of a world point (positive in front). */
  depth(x: number, y: number, z: number): number {
    return (x - this.px) * this.fx + (y - this.py) * this.fy + (z - this.pz) * this.fz;
  }

  /** `SpaceCamera.project(point)`, written into `out`. */
  projectInto(point: Point, out: Projection): Projection {
    const dx = point.x - this.px;
    const dy = point.y - this.py;
    const dz = point.z - this.pz;
    const vx = dx * this.rx + dz * this.rz;
    const vy = dx * this.ux + dy * this.uy + dz * this.uz;
    const vz = dx * this.fx + dy * this.fy + dz * this.fz;
    const scale = this.focal / Math.max(NEAR_PLANE, vz);
    out.x = this.width / 2 + vx * scale;
    out.y = this.height / 2 - vy * scale;
    out.scale = scale;
    out.depth = vz;
    out.visible = vz > NEAR_PLANE;
    return out;
  }

  /**
   * Can any point of a sphere (world centre, radius) land on screen, with `margin` px
   * around the view? Tests the sphere against the view frustum's four side planes and
   * the near plane, so it never says no to a sphere that has a visible point.
   */
  sphereInView(x: number, y: number, z: number, radius: number, margin: number): boolean {
    const dx = x - this.px;
    const dy = y - this.py;
    const dz = z - this.pz;
    const vz = dx * this.fx + dy * this.fy + dz * this.fz;
    if (vz < NEAR_PLANE - radius) return false;
    const vx = dx * this.rx + dz * this.rz;
    const vy = dx * this.ux + dy * this.uy + dz * this.uz;
    const f = this.focal;
    // On screen (with margin) means |vx| * f <= ax * vz and |vy| * f <= ay * vz.
    const ax = this.width / 2 + margin;
    const ay = this.height / 2 + margin;
    const lenX = Math.hypot(f, ax);
    const lenY = Math.hypot(f, ay);
    if ((Math.abs(vx) * f - ax * vz) / lenX > radius) return false;
    if ((Math.abs(vy) * f - ay * vz) / lenY > radius) return false;
    return true;
  }

  /**
   * `SpaceCamera.polygon(points)` for the first `count` points, clipped at the near
   * plane, written into `out` (grown as needed, reused). Returns the screen point count.
   */
  polygonInto(points: readonly Point[], count: number, out: ScreenXY[]): number {
    const cx = this.clipX;
    const cy = this.clipY;
    const cz = this.clipZ;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[(i + 1) % count];
      const ax = (a.x - this.px) * this.rx + (a.z - this.pz) * this.rz;
      const ay = (a.x - this.px) * this.ux + (a.y - this.py) * this.uy + (a.z - this.pz) * this.uz;
      const az = (a.x - this.px) * this.fx + (a.y - this.py) * this.fy + (a.z - this.pz) * this.fz;
      const bz = (b.x - this.px) * this.fx + (b.y - this.py) * this.fy + (b.z - this.pz) * this.fz;
      const av = az >= NEAR_PLANE;
      const bv = bz >= NEAR_PLANE;
      if (av) {
        cx[n] = ax;
        cy[n] = ay;
        cz[n] = az;
        n++;
      }
      if (av !== bv) {
        const bx = (b.x - this.px) * this.rx + (b.z - this.pz) * this.rz;
        const by = (b.x - this.px) * this.ux + (b.y - this.py) * this.uy + (b.z - this.pz) * this.uz;
        const t = (NEAR_PLANE - az) / (bz - az);
        cx[n] = ax + (bx - ax) * t;
        cy[n] = ay + (by - ay) * t;
        cz[n] = NEAR_PLANE;
        n++;
      }
    }
    while (out.length < n) out.push({ x: 0, y: 0 });
    for (let i = 0; i < n; i++) {
      out[i].x = this.width / 2 + (cx[i] * this.focal) / cz[i];
      out[i].y = this.height / 2 - (cy[i] * this.focal) / cz[i];
    }
    return n;
  }
}
