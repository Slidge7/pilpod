import type { Bounds, Point } from "./layout";

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export type CameraState = { x: number; y: number; z: number; yaw: number; pitch: number; distance: number };
export type Projection = { x: number; y: number; scale: number; depth: number; visible: boolean };

export const MIN_DISTANCE = 380;
export const MAX_DISTANCE = 120000;
/** Allows tilting all the way down to floor level (looking gently upward across the cards & walls). */
export const MIN_PITCH = -0.14;
export const MAX_PITCH = 1.48;
/** Minimum camera world altitude so floor-level tilt skims right above the island deck (y = 0) and floor (y = -50). */
export const MIN_CAMERA_Y = 18;
export const DEFAULT_TARGET_Y = 140;
export const DEFAULT_AERIAL_PITCH = 0.74;
export const DEFAULT_ORBIT_SPEED = 0.16;

export type AerialViewPresetId = "floor" | "low" | "aerial" | "high" | "top" | "close" | "wide";

export type AerialViewPreset = {
  id: AerialViewPresetId;
  label: string;
  title: string;
  pitch: number;
  zoom: number;
};

export const AERIAL_VIEW_PRESETS: readonly AerialViewPreset[] = [
  { id: "floor", label: "Floor", title: "Floor-level skim looking across cards toward the walls", pitch: -0.05, zoom: 0.78 },
  { id: "low", label: "Low", title: "Dramatic low-angle cinematic sweep", pitch: 0.16, zoom: 0.88 },
  { id: "aerial", label: "Aerial", title: "Balanced 3D aerial view", pitch: DEFAULT_AERIAL_PITCH, zoom: 1.0 },
  { id: "high", label: "High", title: "Elevated high-angle overwatch", pitch: 1.12, zoom: 1.05 },
  { id: "top", label: "Top", title: "Top-down tactical overview", pitch: 1.44, zoom: 1.0 },
  { id: "close", label: "Close", title: "Close-up flyby right around the cards", pitch: 0.42, zoom: 0.52 },
  { id: "wide", label: "Wide", title: "Wide panoramic establishing view", pitch: 0.54, zoom: 1.42 },
];

export type AerialSpeedId = "slow" | "normal" | "fast";

export const AERIAL_SPEEDS: readonly { id: AerialSpeedId; label: string; radPerSec: number }[] = [
  { id: "slow", label: "Slow", radPerSec: 0.08 },
  { id: "normal", label: "Normal", radPerSec: DEFAULT_ORBIT_SPEED },
  { id: "fast", label: "Fast", radPerSec: 0.32 },
];

export type AerialViewOptions = {
  instant?: boolean;
  speed?: number;
  pitch?: number;
  zoom?: number;
  circling?: boolean;
};

/**
 * 3D perspective camera over PilPod Space's X/Z world plane, with ground-plane
 * panning, cursor-anchored zooming, inertial glide, and continuous aerial orbit.
 */
export class SpaceCamera {
  current: CameraState = { x: 0, y: DEFAULT_TARGET_Y, z: 0, yaw: 0.45, pitch: DEFAULT_AERIAL_PITCH, distance: 2400 };
  goal: CameraState = { ...this.current };
  width = 1;
  height = 1;

  /** Horizontal pan inertia (world units / sec). */
  vx = 0;
  vz = 0;

  /** Continuous aerial orbit state around a selected browser town / bounds. */
  orbitActive = false;
  orbitBounds: Bounds | null = null;
  orbitSpeed = DEFAULT_ORBIT_SPEED;
  orbitPitch = DEFAULT_AERIAL_PITCH;
  orbitZoom = 1;

  /** Approximate camera world travel speed from the latest frame (for warp FX). */
  travelSpeed = 0;

  /** Tracks cinematic long-distance flights for smoother easing. */
  private cinematicUntil = 0;

  /** Desired target altitude before floor-collision lift is applied. */
  private baseTargetY = DEFAULT_TARGET_Y;

  get focal() {
    return this.height / (2 * Math.tan((55 * Math.PI) / 360));
  }

  get position(): Point {
    return this.positionFor(this.current);
  }

  positionFor(c: CameraState): Point {
    const cp = Math.cos(c.pitch);
    return {
      x: c.x + c.distance * cp * Math.sin(c.yaw),
      y: c.y + c.distance * Math.sin(c.pitch),
      z: c.z + c.distance * cp * Math.cos(c.yaw),
    };
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  basis(state = this.current) {
    const { yaw, pitch } = state;
    const f = { x: -Math.cos(pitch) * Math.sin(yaw), y: -Math.sin(pitch), z: -Math.cos(pitch) * Math.cos(yaw) };
    const r = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
    const u = { x: -Math.sin(yaw) * Math.sin(pitch), y: Math.cos(pitch), z: -Math.cos(yaw) * Math.sin(pitch) };
    return { f, r, u };
  }

  view(point: Point, state = this.current): Point {
    const pos = this.positionFor(state);
    const { f, r, u } = this.basis(state);
    const dx = point.x - pos.x;
    const dy = point.y - pos.y;
    const dz = point.z - pos.z;
    return {
      x: dx * r.x + dy * r.y + dz * r.z,
      y: dx * u.x + dy * u.y + dz * u.z,
      z: dx * f.x + dy * f.y + dz * f.z,
    };
  }

  project(point: Point, state = this.current): Projection {
    const p = this.view(point, state);
    const scale = this.focal / Math.max(30, p.z);
    return {
      x: this.width / 2 + p.x * scale,
      y: this.height / 2 - p.y * scale,
      scale,
      depth: p.z,
      visible: p.z > 30,
    };
  }

  /** Clip 3D polygons at the near plane so towns & platforms never pop when flying over them. */
  polygon(points: Point[]): { x: number; y: number }[] {
    const input = points.map((point) => this.view(point));
    const clipped: Point[] = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i];
      const b = input[(i + 1) % input.length];
      const av = a.z >= 30;
      const bv = b.z >= 30;
      if (av) clipped.push(a);
      if (av !== bv) {
        const t = (30 - a.z) / (b.z - a.z);
        clipped.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: 30,
        });
      }
    }
    return clipped.map((p) => ({
      x: this.width / 2 + (p.x * this.focal) / p.z,
      y: this.height / 2 - (p.y * this.focal) / p.z,
    }));
  }

  /** Convert a screen point at camera-space `depth` back into 3D world coordinates (for 3D card dragging & height adjustment). */
  unproject(sx: number, sy: number, depth: number, state = this.current): Point {
    const { f, r, u } = this.basis(state);
    const pos = this.positionFor(state);
    const d = Math.max(40, depth);
    const vx = ((sx - this.width / 2) * d) / this.focal;
    const vy = (-(sy - this.height / 2) * d) / this.focal;
    return {
      x: pos.x + r.x * vx + u.x * vy + f.x * d,
      y: pos.y + r.y * vx + u.y * vy + f.y * d,
      z: pos.z + r.z * vx + u.z * vy + f.z * d,
    };
  }

  /** Cast a screen ray onto a horizontal plane at `altitude`. */
  ground(x: number, y: number, altitude = 0, state = this.current): Point | null {
    const { f, r, u } = this.basis(state);
    const pos = this.positionFor(state);
    const sx = (x - this.width / 2) / this.focal;
    const sy = -(y - this.height / 2) / this.focal;
    const ray = {
      x: f.x + r.x * sx + u.x * sy,
      y: f.y + r.y * sx + u.y * sy,
      z: f.z + r.z * sx + u.z * sy,
    };
    if (Math.abs(ray.y) < 0.0001) return null;
    const t = (altitude - pos.y) / ray.y;
    if (t <= 0) return null;
    return { x: pos.x + ray.x * t, y: altitude, z: pos.z + ray.z * t };
  }

  /** Compute the framing distance for `bounds` given a yaw & pitch, with viewport margin for HUD/dock. */
  distanceForBounds(bounds: Bounds, yaw = this.goal.yaw, pitch = this.goal.pitch, marginX = 90, marginY = 165): number {
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const cy = DEFAULT_TARGET_Y;
    const tanV = Math.max(0.22, (this.height - Math.min(this.height * 0.42, marginY)) / (2 * this.focal));
    const tanH = Math.max(0.22, (this.width - Math.min(this.width * 0.35, marginX)) / (2 * this.focal));
    let distance = 760;
    for (const px of [bounds.minX, bounds.maxX]) {
      for (const pz of [bounds.minZ, bounds.maxZ]) {
        for (const py of [0, 340]) {
          const rx = px - cx;
          const ry = py - cy;
          const rz = pz - cz;
          const right = Math.cos(yaw) * rx - Math.sin(yaw) * rz;
          const up = -Math.sin(yaw) * Math.sin(pitch) * rx + Math.cos(pitch) * ry - Math.cos(yaw) * Math.sin(pitch) * rz;
          const depth = -Math.cos(pitch) * Math.sin(yaw) * rx - Math.sin(pitch) * ry - Math.cos(pitch) * Math.cos(yaw) * rz;
          distance = Math.max(distance, Math.abs(right) / tanH - depth, Math.abs(up) / tanV - depth);
        }
      }
    }
    return clamp(distance + 120, 760, MAX_DISTANCE);
  }

  frame(bounds: Bounds, instant = false) {
    this.stopOrbit();
    this.vx = 0;
    this.vz = 0;
    this.baseTargetY = DEFAULT_TARGET_Y;
    const x = (bounds.minX + bounds.maxX) / 2;
    const z = (bounds.minZ + bounds.maxZ) / 2;
    const distance = this.distanceForBounds(bounds, this.goal.yaw, this.goal.pitch);
    this.goal = { ...this.goal, x, y: DEFAULT_TARGET_Y, z, distance };
    this.keepAboveGround();
    if (instant) {
      this.current = { ...this.goal };
      this.cinematicUntil = 0;
    } else {
      this.cinematicUntil = 0.85;
    }
  }

  /**
   * Fly smoothly to a browser town or district in a cinematic aerial view
   * and optionally circle continuously around it.
   */
  startAerialOrbit(bounds: Bounds, options: AerialViewOptions = {}) {
    this.vx = 0;
    this.vz = 0;
    this.baseTargetY = DEFAULT_TARGET_Y;
    this.orbitBounds = { ...bounds };
    this.orbitActive = options.circling ?? true;
    this.orbitZoom = clamp(options.zoom ?? 1, 0.28, 2.6);
    this.orbitSpeed = options.speed ?? DEFAULT_ORBIT_SPEED;
    this.orbitPitch = clamp(options.pitch ?? DEFAULT_AERIAL_PITCH, MIN_PITCH, MAX_PITCH);

    const x = (bounds.minX + bounds.maxX) / 2;
    const z = (bounds.minZ + bounds.maxZ) / 2;
    const baseDist = this.distanceForBounds(bounds, this.goal.yaw, this.orbitPitch, 110, 190);
    const distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
    this.goal = {
      ...this.goal,
      x,
      y: DEFAULT_TARGET_Y,
      z,
      pitch: this.orbitPitch,
      distance,
    };
    this.keepAboveGround();
    if (options.instant) {
      this.current = { ...this.goal };
      this.cinematicUntil = 0;
    } else {
      this.cinematicUntil = 1.0;
    }
  }

  /**
   * Update aerial view parameters (angle, zoom, circling speed/state) on the selected
   * area smoothly without resetting the current yaw.
   */
  applyAerialView(bounds: Bounds, options: AerialViewOptions = {}) {
    this.vx = 0;
    this.vz = 0;
    this.baseTargetY = DEFAULT_TARGET_Y;
    this.orbitBounds = { ...bounds };
    if (options.circling !== undefined) this.orbitActive = options.circling;
    if (options.zoom !== undefined) this.orbitZoom = clamp(options.zoom, 0.28, 2.6);
    if (options.speed !== undefined) this.orbitSpeed = options.speed;
    if (options.pitch !== undefined) this.orbitPitch = clamp(options.pitch, MIN_PITCH, MAX_PITCH);

    const x = (bounds.minX + bounds.maxX) / 2;
    const z = (bounds.minZ + bounds.maxZ) / 2;
    const baseDist = this.distanceForBounds(bounds, this.goal.yaw, this.orbitPitch, 110, 190);
    const distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
    this.goal = {
      ...this.goal,
      x,
      y: DEFAULT_TARGET_Y,
      z,
      pitch: this.orbitPitch,
      distance,
    };
    this.keepAboveGround();
    this.cinematicUntil = 0.75;
  }

  /** Resume orbiting around the current target (or supplied bounds) without teleporting. */
  resumeOrbit(bounds?: Bounds, options: AerialViewOptions = {}) {
    if (bounds) {
      this.startAerialOrbit(bounds, { ...options, circling: true });
      return;
    }
    if (this.orbitBounds) {
      this.orbitActive = true;
      this.orbitPitch = clamp(options.pitch ?? this.goal.pitch, MIN_PITCH, MAX_PITCH);
      if (options.speed !== undefined) this.orbitSpeed = options.speed;
      if (options.zoom !== undefined) this.orbitZoom = clamp(options.zoom, 0.28, 2.6);
      this.vx = 0;
      this.vz = 0;
      return;
    }
    // Orbit around whatever point the camera is currently looking at.
    const r = Math.max(450, this.goal.distance * 0.35);
    this.orbitBounds = {
      minX: this.goal.x - r,
      maxX: this.goal.x + r,
      minZ: this.goal.z - r,
      maxZ: this.goal.z + r,
    };
    this.orbitPitch = clamp(options.pitch ?? this.goal.pitch, MIN_PITCH, MAX_PITCH);
    if (options.speed !== undefined) this.orbitSpeed = options.speed;
    this.orbitZoom = clamp(options.zoom ?? 1, 0.28, 2.6);
    this.orbitActive = true;
  }

  stopOrbit() {
    this.orbitActive = false;
  }

  /** Set tilt pitch directly while clamping to floor-to-top range and keeping above the floor. */
  setPitch(pitch: number) {
    this.goal.pitch = clamp(pitch, MIN_PITCH, MAX_PITCH);
    if (this.orbitActive) this.orbitPitch = this.goal.pitch;
    this.keepAboveGround();
  }

  /** Smoothly fly up close to a specific card at an inviting reading angle. */
  focusPoint(point: Point, distance?: number) {
    this.stopOrbit();
    this.vx = 0;
    this.vz = 0;
    this.baseTargetY = point.y;
    const targetDistance = clamp(distance ?? Math.max(540, this.focal / 0.96), MIN_DISTANCE, 2400);
    this.goal = {
      ...this.goal,
      x: point.x,
      y: point.y,
      z: point.z,
      pitch: clamp(this.goal.pitch, 0.12, 0.95),
      distance: targetDistance,
    };
    this.keepAboveGround();
    this.cinematicUntil = 0.7;
  }

  /**
   * Pan smoothly along the horizontal X/Z ground plane (like an RTS / city map),
   * keeping target elevation steady so dragging never floats into the sky.
   */
  pan(dx: number, dy: number) {
    this.stopOrbit();
    this.baseTargetY = DEFAULT_TARGET_Y;
    const scale = this.goal.distance / this.focal;
    const pitchFactor = 1 / Math.max(0.38, Math.sin(this.goal.pitch));
    const cosY = Math.cos(this.goal.yaw);
    const sinY = Math.sin(this.goal.yaw);
    // Right on screen = (+cosY, -sinY); Down on screen = (+sinY, +cosY) along horizontal plane.
    const moveRight = -dx * scale;
    const moveBack = -dy * scale * pitchFactor;
    this.goal.x += cosY * moveRight + sinY * moveBack;
    this.goal.z += -sinY * moveRight + cosY * moveBack;
    this.keepAboveGround();
    this.clampWorldRadius();
  }

  /**
   * 1:1 ground-plane grab-pan: keeps the exact grabbed world point locked under
   * the pointer as the user drags from (fromX, fromY) to (toX, toY).
   */
  panGround(fromX: number, fromY: number, toX: number, toY: number, altitude = DEFAULT_TARGET_Y) {
    this.stopOrbit();
    this.baseTargetY = DEFAULT_TARGET_Y;
    const a = this.ground(fromX, fromY, altitude, this.goal);
    const b = this.ground(toX, toY, altitude, this.goal);
    if (a && b) {
      const dx = a.x - b.x;
      const dz = a.z - b.z;
      // Guard against extreme horizon-grazing ray spikes at very low pitch.
      const maxJump = Math.max(600, this.goal.distance * 0.9);
      if (Math.hypot(dx, dz) < maxJump) {
        this.goal.x += dx;
        this.goal.z += dz;
        this.keepAboveGround();
        this.clampWorldRadius();
        return;
      }
    }
    this.pan(toX - fromX, toY - fromY);
  }

  /** Impart smooth sliding inertia on pointer release. */
  setInertia(vx: number, vz: number) {
    const maxSpeed = Math.max(1800, this.goal.distance * 2.2);
    const mag = Math.hypot(vx, vz);
    if (mag > maxSpeed) {
      this.vx = (vx / mag) * maxSpeed;
      this.vz = (vz / mag) * maxSpeed;
    } else {
      this.vx = vx;
      this.vz = vz;
    }
  }

  /** Orbit yaw & pitch. Preserves aerial orbit elevation when circling if `keepAutoOrbit` is true. */
  orbit(dx: number, dy: number, keepAutoOrbit = false) {
    if (!keepAutoOrbit) this.stopOrbit();
    this.vx = 0;
    this.vz = 0;
    this.goal.yaw -= dx * 0.0062;
    this.goal.pitch = clamp(this.goal.pitch + dy * 0.0058, MIN_PITCH, MAX_PITCH);
    if (this.orbitActive) {
      this.orbitPitch = this.goal.pitch;
    }
    this.keepAboveGround();
  }

  /**
   * Zoom smoothly toward screen point `(sx, sy)` anchored on the horizontal card plane.
   * When aerial orbit is active, zooming adjusts `orbitZoom` so the user can zoom
   * right into the cards while continuing to circle!
   */
  zoomAt(sx: number, sy: number, factor: number, altitude = DEFAULT_TARGET_Y): boolean {
    const clampedFactor = clamp(factor, 0.55, 1.8);
    if (this.orbitActive && this.orbitBounds) {
      const nextZoom = clamp(this.orbitZoom * clampedFactor, 0.28, 2.6);
      if (Math.abs(nextZoom - this.orbitZoom) < 0.0001) return false;
      this.orbitZoom = nextZoom;
      const baseDist = this.distanceForBounds(this.orbitBounds, this.goal.yaw, this.orbitPitch, 110, 190);
      this.goal.distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
      return true;
    }

    const before = this.ground(sx, sy, altitude, this.goal);
    const nextDistance = clamp(this.goal.distance * clampedFactor, MIN_DISTANCE, MAX_DISTANCE);
    if (Math.abs(nextDistance - this.goal.distance) < 0.01) return false;

    const prevDistance = this.goal.distance;
    this.goal.distance = nextDistance;
    this.goal.y = DEFAULT_TARGET_Y;

    if (before) {
      const after = this.ground(sx, sy, altitude, this.goal);
      if (after) {
        const shiftX = before.x - after.x;
        const shiftZ = before.z - after.z;
        const maxShift = Math.max(500, Math.abs(prevDistance - nextDistance) * 2.5);
        if (Math.hypot(shiftX, shiftZ) < maxShift) {
          this.goal.x += shiftX;
          this.goal.z += shiftZ;
        }
      }
    }
    this.clampWorldRadius();
    this.keepAboveGround();
    return true;
  }

  /**
   * True 3D dolly Move In / Move Out along the cursor ray `(sx, sy)`:
   * - While aerial-orbiting, smoothly moves closer to or further from the orbited area.
   * - In free navigation, physically translates the camera forward/backward through 3D
   *   space along the ray under `(sx, sy)` — gliding smoothly right past cards and across
   *   the floor without stalling at a zoom wall, while staying above `MIN_CAMERA_Y`.
   */
  moveAt(sx: number, sy: number, notches: number, _depth?: number): boolean {
    if (!notches) return false;
    const clampedNotches = clamp(notches, -4, 4);

    if (this.orbitActive && this.orbitBounds) {
      const factor = Math.exp(-clampedNotches * 0.2);
      const nextZoom = clamp(this.orbitZoom * factor, 0.28, 2.6);
      if (Math.abs(nextZoom - this.orbitZoom) < 0.0001) return false;
      this.orbitZoom = nextZoom;
      const baseDist = this.distanceForBounds(this.orbitBounds, this.goal.yaw, this.orbitPitch, 110, 190);
      this.goal.distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
      this.keepAboveGround();
      return true;
    }

    this.vx = 0;
    this.vz = 0;
    this.baseTargetY = DEFAULT_TARGET_Y;

    const { f, r, u } = this.basis(this.goal);
    const pos = this.positionFor(this.goal);
    const rx = (sx - this.width / 2) / this.focal;
    const ry = -(sy - this.height / 2) / this.focal;
    const dirX = f.x + r.x * rx + u.x * ry;
    const dirY = f.y + r.y * rx + u.y * ry;
    const dirZ = f.z + r.z * rx + u.z * ry;
    const dirLen = Math.max(1e-5, Math.hypot(dirX, dirY, dirZ));
    const ux = dirX / dirLen;
    const uy = dirY / dirLen;
    const uz = dirZ / dirLen;

    // Step scales naturally with current distance so movement is swift from afar and precise up close.
    const step = clampedNotches * Math.max(150, this.goal.distance * 0.22);
    const nextPosX = pos.x + ux * step;
    const nextPosY = clamp(pos.y + uy * step, MIN_CAMERA_Y, MAX_DISTANCE);
    const nextPosZ = pos.z + uz * step;

    const sinP = Math.sin(this.goal.pitch);
    let nextDistance = this.goal.distance;
    if (sinP > 0.12) {
      // When pitched downward, keep the orbit pivot anchored cleanly on the card plane while moving in/out.
      const planeDist = (nextPosY - this.baseTargetY) / sinP;
      nextDistance = clamp(planeDist, MIN_DISTANCE, MAX_DISTANCE);
    }

    // Reconstruct the pivot so the camera physically arrives at (nextPosX, nextPosY, nextPosZ).
    this.goal.distance = nextDistance;
    this.goal.x = nextPosX + f.x * nextDistance;
    this.goal.z = nextPosZ + f.z * nextDistance;
    this.goal.y = Math.max(this.baseTargetY, nextPosY + f.y * nextDistance);

    this.clampWorldRadius();
    this.keepAboveGround();
    return true;
  }

  zoom(delta: number) {
    const factor = Math.exp(clamp(delta, -300, 300) * 0.0016);
    if (this.orbitActive && this.orbitBounds) {
      this.orbitZoom = clamp(this.orbitZoom * factor, 0.28, 2.6);
      const baseDist = this.distanceForBounds(this.orbitBounds, this.goal.yaw, this.orbitPitch, 110, 190);
      this.goal.distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
    } else {
      this.goal.distance = clamp(this.goal.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
    }
    this.keepAboveGround();
  }

  keepAboveGround() {
    const minTargetY = MIN_CAMERA_Y - this.goal.distance * Math.sin(this.goal.pitch);
    this.goal.y = Math.max(this.baseTargetY, minTargetY);
  }

  private clampWorldRadius() {
    const radius = Math.hypot(this.goal.x, this.goal.z);
    if (radius > MAX_DISTANCE) {
      this.goal.x *= MAX_DISTANCE / radius;
      this.goal.z *= MAX_DISTANCE / radius;
    }
  }

  step(dt: number): boolean {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    let moving = false;

    // Continuous aerial circling around the selected browser town.
    if (this.orbitActive && this.orbitBounds) {
      this.goal.yaw += this.orbitSpeed * safeDt;
      const cx = (this.orbitBounds.minX + this.orbitBounds.maxX) / 2;
      const cz = (this.orbitBounds.minZ + this.orbitBounds.maxZ) / 2;
      this.goal.x = cx;
      this.goal.z = cz;
      this.goal.pitch = this.orbitPitch;
      const baseDist = this.distanceForBounds(this.orbitBounds, this.goal.yaw, this.orbitPitch, 110, 190);
      this.goal.distance = clamp(baseDist * this.orbitZoom, MIN_DISTANCE, MAX_DISTANCE);
      this.keepAboveGround();
      moving = true;
    }

    // Apply inertial glide after a pan release.
    if (!this.orbitActive && (Math.abs(this.vx) > 2 || Math.abs(this.vz) > 2)) {
      this.goal.x += this.vx * safeDt;
      this.goal.z += this.vz * safeDt;
      this.clampWorldRadius();
      const decay = Math.exp(-safeDt * 7.5);
      this.vx *= decay;
      this.vz *= decay;
      if (Math.hypot(this.vx, this.vz) < 4) {
        this.vx = 0;
        this.vz = 0;
      } else {
        moving = true;
      }
    }

    if (this.cinematicUntil > 0) {
      this.cinematicUntil = Math.max(0, this.cinematicUntil - safeDt);
    }

    const prevPos = this.positionFor(this.current);
    const rate = this.cinematicUntil > 0 ? 7.2 : 13.5;
    const blend = 1 - Math.exp(-safeDt * rate);

    for (const key of Object.keys(this.current) as (keyof CameraState)[]) {
      const difference = this.goal[key] - this.current[key];
      const epsilon = key === "yaw" || key === "pitch" ? 0.0001 : 0.05;
      if (Math.abs(difference) > epsilon) {
        this.current[key] += difference * blend;
        moving = true;
      } else {
        this.current[key] = this.goal[key];
      }
    }

    const nextPos = this.positionFor(this.current);
    this.travelSpeed = Math.hypot(nextPos.x - prevPos.x, nextPos.y - prevPos.y, nextPos.z - prevPos.z) / safeDt;

    return moving;
  }
}
