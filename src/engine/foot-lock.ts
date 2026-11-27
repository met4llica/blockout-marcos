import type { V3 } from './types'

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
})
const length = (a: V3) => Math.hypot(a.x, a.y, a.z)

/** Rotate vector `v` by the shortest-arc rotation from unit vector `from` to unit vector `to`. */
function rotateFromTo(v: V3, from: V3, to: V3): V3 {
  const c = dot(from, to)
  if (c > 1 - 1e-8) return v
  if (c < -1 + 1e-8) return mul(v, -1)
  const k = cross(from, to)
  return add(add(mul(v, c), cross(k, v)), mul(k, dot(k, v) / (1 + c)))
}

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

/**
 * Analytic two-bone IK, rotating the original animated bend plane (hip->foot) onto hip->target
 * so knees never flip backwards; straight legs fall back to the entity's forward heading (-Z default).
 */
export function solveTwoBoneIK(
  hip: V3,
  knee: V3,
  foot: V3,
  target: V3,
  forwardHint?: V3
): { knee: V3; foot: V3 } {
  const a = length(sub(knee, hip)), b = length(sub(foot, knee))
  if (a < 1e-8 || b < 1e-8) return { knee: { ...knee }, foot: { ...foot } }
  const delta = sub(target, hip), distance = length(delta)
  const axis = distance > 1e-8 ? mul(delta, 1 / distance) : { x: 0, y: -1, z: 0 }
  const d = Math.max(Math.abs(a - b) + 1e-8, Math.min(a + b - 1e-8, distance))
  const along = (a * a - b * b + d * d) / (2 * d)

  const thigh = sub(knee, hip)
  const origDelta = sub(foot, hip), origDist = length(origDelta)
  let bend: V3 = { x: 0, y: 0, z: 0 }
  if (origDist > 1e-8) {
    const origAxis = mul(origDelta, 1 / origDist)
    const origBend = sub(thigh, mul(origAxis, dot(thigh, origAxis)))
    if (length(origBend) > 1e-6) {
      const rotated = rotateFromTo(origBend, origAxis, axis)
      bend = sub(rotated, mul(axis, dot(rotated, axis)))
    }
  }
  if (length(bend) < 1e-6) {
    const primary = forwardHint && length(forwardHint) > 1e-8 ? forwardHint : { x: 0, y: 0, z: -1 }
    bend = sub(primary, mul(axis, dot(primary, axis)))
    if (length(bend) < 1e-8) {
      const fallback = Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
      bend = sub(fallback, mul(axis, dot(fallback, axis)))
    }
  }
  bend = mul(bend, Math.sqrt(Math.max(0, a * a - along * along)) / length(bend))
  return { knee: add(add(hip, mul(axis, along)), bend), foot: add(hip, mul(axis, d)) }
}
