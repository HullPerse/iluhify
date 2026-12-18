import type { Direction } from '../types';

/** Virtual coordinate space. Physics is independent of the render resolution. */
const SPACE = 1024;
const PERSONAL_SPACE = 0.95;
const MAX_VELOCITY = 6;
const ALIGNMENT_FACTOR = 0.8;
/** Ramp speed of the pull towards the destination cell (obamify uses 0.13). */
const DEFAULT_DST_FORCE = 0.45;

export interface MorphSimOptions {
  side: number;
  /** destination index → source pixel index */
  assignments: Uint32Array;
  dstForce?: number;
}

/**
 * Particle simulation ported from obamify's morph_sim.rs, optimized with typed
 * arrays and a counting-sort neighbor grid. Every seed (source pixel) starts on
 * its source grid cell and flies to the destination cell chosen by the genetic
 * optimizer, keeping its color the whole time. Stepping in reverse plays the
 * whole transformation backwards.
 */
export class MorphSim {
  readonly side: number;
  readonly n: number;
  readonly pixelSize: number;
  readonly dstForce: number;

  /** Current seed positions, y-down, in the 1024×1024 virtual space. */
  readonly posX: Float32Array;
  readonly posY: Float32Array;

  /** Final "Ilya" lattice positions for every seed (forward destination). */
  readonly assignedX: Float32Array;
  readonly assignedY: Float32Array;

  direction: Direction = 'forward';
  elapsedFrames = 0;

  /** Current destination per seed (equals assignedX/Y in forward mode). */
  readonly dstX: Float32Array;
  readonly dstY: Float32Array;

  private readonly srcX: Float32Array;
  private readonly srcY: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly ax: Float32Array;
  private readonly ay: Float32Array;

  // Neighbor lookup grid (counting sort, no per-frame allocations).
  private readonly starts: Int32Array;
  private readonly cursor: Int32Array;
  private readonly order: Int32Array;
  private readonly bucketOf: Int32Array;

  private startMeanDistance = 1;
  private readonly sampleStep: number;

  constructor(options: MorphSimOptions) {
    const { side, assignments } = options;
    this.side = side;
    this.n = side * side;
    this.pixelSize = SPACE / side;
    this.dstForce = options.dstForce ?? DEFAULT_DST_FORCE;

    const n = this.n;
    this.posX = new Float32Array(n);
    this.posY = new Float32Array(n);
    this.assignedX = new Float32Array(n);
    this.assignedY = new Float32Array(n);
    this.dstX = new Float32Array(n);
    this.dstY = new Float32Array(n);
    this.srcX = new Float32Array(n);
    this.srcY = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.ax = new Float32Array(n);
    this.ay = new Float32Array(n);

    this.starts = new Int32Array(n + 1);
    this.cursor = new Int32Array(n);
    this.order = new Int32Array(n);
    this.bucketOf = new Int32Array(n);
    this.sampleStep = Math.max(1, Math.floor(n / 4096));

    const ps = this.pixelSize;
    for (let i = 0; i < n; i++) {
      const sx = i % side;
      const sy = (i / side) | 0;
      this.srcX[i] = (sx + 0.5) * ps;
      this.srcY[i] = (sy + 0.5) * ps;
    }
    for (let d = 0; d < n; d++) {
      const s = assignments[d];
      const dx = d % side;
      const dy = (d / side) | 0;
      this.assignedX[s] = (dx + 0.5) * ps;
      this.assignedY[s] = (dy + 0.5) * ps;
    }

    this.reset('forward');
  }

  /** Put every seed back on the start lattice for the given playback direction. */
  reset(direction: Direction): void {
    this.direction = direction;
    const n = this.n;
    const forward = direction === 'forward';
    for (let i = 0; i < n; i++) {
      if (forward) {
        this.posX[i] = this.srcX[i];
        this.posY[i] = this.srcY[i];
        this.dstX[i] = this.assignedX[i];
        this.dstY[i] = this.assignedY[i];
      } else {
        this.posX[i] = this.assignedX[i];
        this.posY[i] = this.assignedY[i];
        this.dstX[i] = this.srcX[i];
        this.dstY[i] = this.srcY[i];
      }
      this.vx[i] = 0;
      this.vy[i] = 0;
      this.ax[i] = 0;
      this.ay[i] = 0;
    }
    this.elapsedFrames = 0;
    this.startMeanDistance = Math.max(1, this.meanDistance());
  }

  /** Advance the simulation by one 60 Hz step. */
  step(): void {
    const n = this.n;
    const side = this.side;
    const ps = this.pixelSize;
    const posX = this.posX;
    const posY = this.posY;
    const vx = this.vx;
    const vy = this.vy;
    const ax = this.ax;
    const ay = this.ay;
    const dstX = this.dstX;
    const dstY = this.dstY;

    // 1) Wall repulsion + destination attraction.
    const wallPersonal = ps * PERSONAL_SPACE * 0.5;
    const elapsed = this.elapsedFrames / 60;
    const ramp = elapsed * this.dstForce;
    const factor = Math.min(ramp * ramp * ramp, 1000);

    for (let i = 0; i < n; i++) {
      const x = posX[i];
      const y = posY[i];
      let accX = ax[i];
      let accY = ay[i];

      if (x < wallPersonal) accX += (wallPersonal - x) / wallPersonal;
      else if (x > SPACE - wallPersonal) accX -= (x - (SPACE - wallPersonal)) / wallPersonal;
      if (y < wallPersonal) accY += (wallPersonal - y) / wallPersonal;
      else if (y > SPACE - wallPersonal) accY -= (y - (SPACE - wallPersonal)) / wallPersonal;

      if (factor > 0) {
        const dx = dstX[i] - x;
        const dy = dstY[i] - y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const pull = (dist * factor) / SPACE;
        accX += dx * pull;
        accY += dy * pull;
      }

      ax[i] = accX;
      ay[i] = accY;
    }

    // 2) Bucket seeds into a uniform grid (counting sort).
    const starts = this.starts;
    const cursor = this.cursor;
    const order = this.order;
    const bucketOf = this.bucketOf;
    starts.fill(0);

    for (let i = 0; i < n; i++) {
      let gx = (posX[i] / ps) | 0;
      let gy = (posY[i] / ps) | 0;
      if (gx < 0) gx = 0;
      else if (gx >= side) gx = side - 1;
      if (gy < 0) gy = 0;
      else if (gy >= side) gy = side - 1;
      const b = gy * side + gx;
      bucketOf[i] = b;
      starts[b + 1]++;
    }
    for (let b = 0; b < n; b++) starts[b + 1] += starts[b];
    cursor.set(starts.subarray(0, n));
    for (let i = 0; i < n; i++) {
      const b = bucketOf[i];
      order[cursor[b]++] = i;
    }

    // 3) Neighbor forces: soft repulsion, cohesion of equal "strokes" and
    //    velocity alignment (identical to morph_sim.rs, where all cells share
    //    stroke_id 0, so repulsion is reduced to 20% by the 0.8 attraction).
    const personalSpace = ps * PERSONAL_SPACE;

    for (let i = 0; i < n; i++) {
      const b = bucketOf[i];
      const gx = b % side;
      const gy = (b / side) | 0;
      const x0 = posX[i];
      const y0 = posY[i];
      let accX = ax[i];
      let accY = ay[i];
      let avgX = 0;
      let avgY = 0;
      let count = 0;

      const nx0 = gx > 0 ? gx - 1 : 0;
      const nx1 = gx < side - 1 ? gx + 1 : side - 1;
      const ny0 = gy > 0 ? gy - 1 : 0;
      const ny1 = gy < side - 1 ? gy + 1 : side - 1;

      for (let ny = ny0; ny <= ny1; ny++) {
        const rowBase = ny * side;
        for (let nx = nx0; nx <= nx1; nx++) {
          const nb = rowBase + nx;
          const end = starts[nb + 1];
          for (let k = starts[nb]; k < end; k++) {
            const j = order[k];
            if (j === i) continue;
            const dx = posX[j] - x0;
            const dy = posY[j] - y0;
            const distSq = dx * dx + dy * dy;
            if (distSq === 0) {
              const h =
                (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(j + 1, 0x85ebca6b)) >>> 0;
              accX += (((h & 0xffff) / 0xffff) - 0.5) * 0.1;
              accY += ((((h >>> 16) & 0xffff) / 0xffff) - 0.5) * 0.1;
              continue;
            }
            if (distSq < personalSpace * personalSpace) {
              const dist = Math.sqrt(distSq);
              const weight = ((personalSpace - dist) / personalSpace) / dist;
              // -weight (neighbour repulsion) + 0.8 × weight (stroke attraction)
              const net = -0.2 * weight;
              accX += dx * net;
              accY += dy * net;
              avgX += vx[j] * weight;
              avgY += vy[j] * weight;
              count += weight;
            }
          }
        }
      }

      if (count > 0) {
        accX += (avgX / count - vx[i]) * ALIGNMENT_FACTOR;
        accY += (avgY / count - vy[i]) * ALIGNMENT_FACTOR;
      }
      ax[i] = accX;
      ay[i] = accY;
    }

    // 4) Integrate velocities and positions.
    for (let i = 0; i < n; i++) {
      const nvx = (vx[i] + ax[i]) * 0.97;
      const nvy = (vy[i] + ay[i]) * 0.97;
      ax[i] = 0;
      ay[i] = 0;
      vx[i] = nvx;
      vy[i] = nvy;
      let dx = nvx;
      let dy = nvy;
      if (dx > MAX_VELOCITY) dx = MAX_VELOCITY;
      else if (dx < -MAX_VELOCITY) dx = -MAX_VELOCITY;
      if (dy > MAX_VELOCITY) dy = MAX_VELOCITY;
      else if (dy < -MAX_VELOCITY) dy = -MAX_VELOCITY;
      posX[i] += dx;
      posY[i] += dy;
    }

    this.elapsedFrames++;
  }

  meanDistance(): number {
    const n = this.n;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const dx = this.dstX[i] - this.posX[i];
      const dy = this.dstY[i] - this.posY[i];
      sum += Math.sqrt(dx * dx + dy * dy);
    }
    return sum / n;
  }

  /** 0..1 progress along the morph, based on how far seeds still have to travel. */
  estimateProgress(): number {
    const n = this.n;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i += this.sampleStep) {
      const dx = this.dstX[i] - this.posX[i];
      const dy = this.dstY[i] - this.posY[i];
      sum += Math.sqrt(dx * dx + dy * dy);
      count++;
    }
    const mean = count > 0 ? sum / count : 0;
    return Math.max(0, Math.min(1, 1 - mean / this.startMeanDistance));
  }

  /** True when particles have practically arrived and the frame can snap cleanly. */
  hasSettled(): boolean {
    if (this.elapsedFrames >= 540) return true;
    if (this.elapsedFrames < 150) return false;
    const n = this.n;
    let sum = 0;
    let max = 0;
    for (let i = 0; i < n; i++) {
      const dx = this.dstX[i] - this.posX[i];
      const dy = this.dstY[i] - this.posY[i];
      const d = Math.sqrt(dx * dx + dy * dy);
      sum += d;
      if (d > max) max = d;
    }
    return sum / n < 0.12 && max < 0.55;
  }

  /** Place every seed exactly on its destination lattice (crisp final image). */
  snapToTarget(): void {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      this.posX[i] = this.dstX[i];
      this.posY[i] = this.dstY[i];
      this.vx[i] = 0;
      this.vy[i] = 0;
      this.ax[i] = 0;
      this.ay[i] = 0;
    }
  }
}
