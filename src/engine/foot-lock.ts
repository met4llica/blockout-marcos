import type { V3 } from './types'

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z
const length = (a: V3) => Math.hypot(a.x, a.y, a.z)

/**
 * Clip-space height comparison: independent of blocking speed and world translation.
 * A foot must stay close to both the lowest current foot AND the clip/ground floor,
 * preventing mid-air pinning during jumps, run flight phases or floating clips.
 */
export function animationFootContact(
  height: number,
  lowest: number,
  wasPlanted: boolean,
  floor = lowest,
  maxGroundHeight = Infinity
): boolean {
  const relativeLimit = wasPlanted ? 0.045 : 0.02
  const floorLimit = wasPlanted ? 0.075 : 0.05
  const groundLimit = wasPlanted ? maxGroundHeight + 0.025 : maxGroundHeight
  return (
    height - lowest <= relativeLimit &&
    height - floor <= floorLimit &&
    height <= groundLimit
  )
}

/** True when an entity rotates in place without translating (idle turn / pivot). */
export function isSpinningInPlace(linearSpeed: number, angularSpeed: number): boolean {
  return Math.abs(angularSpeed) > 0.08 && linearSpeed < 0.12
}

export function footReleaseWeight(seconds: number): number {
  const t = Math.max(0, Math.min(1, seconds / 0.1))
  return 1 - t * t * (3 - 2 * t)
}

/** World-space metres/seconds. Fixed samples, never previous rendered frames. */
export function footContact(previous: V3, current: V3, dt: number, speed = 0.2, height = 0.12): boolean {
  return dt > 0 && current.y <= height && current.y >= -height && length(sub(current, previous)) / dt < speed
}

/** Analytic two-bone IK, preserving the animated bend plane; unreachable targets clamp. */
export function solveTwoBoneIK(hip: V3, knee: V3, foot: V3, target: V3): { knee: V3; foot: V3 } {
  const a = length(sub(knee, hip)), b = length(sub(foot, knee))
  if (a < 1e-8 || b < 1e-8) return { knee: { ...knee }, foot: { ...foot } }
  const delta = sub(target, hip), distance = length(delta)
  const axis = distance > 1e-8 ? mul(delta, 1 / distance) : { x: 0, y: -1, z: 0 }
  const d = Math.max(Math.abs(a - b) + 1e-8, Math.min(a + b - 1e-8, distance))
  const along = (a * a - b * b + d * d) / (2 * d)
  let bend = sub(sub(knee, hip), mul(axis, dot(sub(knee, hip), axis)))
  if (length(bend) < 1e-8) {
    const fallback = Math.abs(axis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }
    bend = sub(fallback, mul(axis, dot(fallback, axis)))
  }
  bend = mul(bend, Math.sqrt(Math.max(0, a * a - along * along)) / length(bend))
  return { knee: add(add(hip, mul(axis, along)), bend), foot: add(hip, mul(axis, d)) }
}
