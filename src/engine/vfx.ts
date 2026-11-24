import { mulberry32 } from './random'
import type { RigOffset } from './rigs'
import type { V3, VfxCue } from './types'

export interface EvaluatedFlash {
  cueId: string
  position: V3
  radius: number
  coreColor: string
  outerColor: string
  opacity: number
  rotationZ: number
}

export interface EvaluatedSmokePuff {
  x: number
  y: number
  z: number
  scaleX: number
  scaleY: number
  rotationZ: number
  color: string
  opacity: number
}

export interface EvaluatedSmoke {
  cueId: string
  origin: V3
  puffs: EvaluatedSmokePuff[]
}

export function defaultVfxDuration(kind: VfxCue['kind']): number {
  if (kind === 'flash') return 0.16
  if (kind === 'cameraJolt') return 0.35
  return 2.5
}

/** Deterministic damped camera impulse synced to impact cues (strictly 0 outside [time, time+duration]). */
export function evaluateCameraJolt(cues: readonly VfxCue[] | undefined, time: number): RigOffset {
  const out: RigOffset = { dx: 0, dy: 0, dz: 0, dpan: 0, dtilt: 0, droll: 0 }
  if (!cues?.length) return out
  for (const cue of cues) {
    if (cue.kind !== 'cameraJolt') continue
    const dt = time - cue.time
    const dur = Math.max(0.05, cue.duration)
    if (dt < 0 || dt >= dur) continue
    const u = dt / dur
    const intensity = cue.intensity ?? 1
    const rng = mulberry32(cue.seed)
    const signX = rng() < 0.5 ? -1 : 1
    const signRoll = rng() < 0.5 ? -1 : 1
    const phase = rng() * Math.PI * 2
    // Sharp initial kick that decays cleanly to 0 at u=1.
    const env = Math.exp(-4.5 * u) * (1 - u) * intensity
    const osc = Math.cos(u * 32 + phase)
    const osc2 = Math.sin(u * 41 + phase * 0.7)
    out.dx += signX * osc2 * 0.035 * env
    out.dy += -Math.abs(osc) * 0.045 * env
    out.dz += osc * 0.02 * env
    out.dpan += signX * osc2 * 0.014 * env
    out.dtilt += -osc * 0.022 * env
    out.droll += signRoll * osc * 0.018 * env
  }
  return out
}

/**
 * Screen-aware 3D impact flash: white -> yellow -> orange over 3-4 frames,
 * sized so its projected diameter is >= ~60 px at Seedance 480p (270px wide in 9:16).
 */
export function evaluateFlashCue(
  cue: VfxCue,
  time: number,
  cameraPos: V3,
  vfov: number,
  aspect = 9 / 16,
  previewWidthPx = 270
): EvaluatedFlash | null {
  if (cue.kind !== 'flash') return null
  const dur = Math.max(0.04, cue.duration)
  const dt = time - cue.time
  if (dt < 0 || dt >= dur) return null
  const u = dt / dur
  const intensity = Math.max(0.25, cue.intensity ?? 1)
  const dist = Math.max(
    0.4,
    Math.hypot(
      cue.position.x - cameraPos.x,
      cue.position.y - cameraPos.y,
      cue.position.z - cameraPos.z
    )
  )
  const worldWidth = 2 * dist * Math.tan(vfov / 2) * aspect
  // Target 60 px diameter on a 270px-wide 480p frame so Seedance never misses the flash.
  const targetDiameter = worldWidth * ((60 * Math.min(intensity, 1.6)) / previewWidthPx)
  const pulse = u < 0.35 ? 0.9 + (u / 0.35) * 0.25 : 1.15 - ((u - 0.35) / 0.65) * 0.35
  const radius = Math.max(0.18, (targetDiameter * pulse) / 2)
  const coreColor = u < 0.34 ? '#ffffff' : u < 0.68 ? '#fde047' : '#fb923c'
  const outerColor = u < 0.34 ? '#fde047' : '#ea580c'
  const opacity = u < 0.7 ? 1 : Math.max(0.25, 1 - (u - 0.7) / 0.3)
  const rng = mulberry32(cue.seed)
  return {
    cueId: cue.id,
    position: cue.position,
    radius,
    coreColor,
    outerColor,
    opacity,
    rotationZ: rng() * Math.PI * 2 + u * 0.4
  }
}

const DARK_SMOKE_SHADES = ['#141414', '#191919', '#1e1e1e', '#232323'] as const

/**
 * Closed-form ragged dark smoke plume: dense (#141414-#232323, base opacity 0.88-0.96)
 * from the exact impact frame and impact point, tilted by wind, zero state accumulation.
 */
export function evaluateSmokeCue(cue: VfxCue, time: number): EvaluatedSmoke | null {
  if (cue.kind !== 'smoke') return null
  const dur = Math.max(0.2, cue.duration)
  const dt = time - cue.time
  if (dt < 0 || dt > dur) return null
  const intensity = Math.max(0.3, cue.intensity ?? 1)
  const windX = cue.wind?.x ?? 0.95
  const windZ = cue.wind?.z ?? -0.25
  const puffCount = 32
  const puffs: EvaluatedSmokePuff[] = []
  const rng = mulberry32(cue.seed)
  const globalFade = dt > dur * 0.82 ? Math.max(0, 1 - (dt - dur * 0.82) / (dur * 0.18)) : 1

  for (let i = 0; i < puffCount; i++) {
    const birthStagger = i < 8 ? 0 : (i / puffCount) * Math.min(0.45, dur * 0.35)
    const age = dt - birthStagger
    const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng()
    if (age < 0) continue
    const riseSpeed = (0.75 + r1 * 0.95) * (0.8 + 0.2 * intensity)
    const spread = 0.06 + age * (0.22 + r2 * 0.28)
    const angle = r3 * Math.PI * 2 + age * (r4 - 0.5) * 1.4
    // Asymmetric ragged aspect + wind shear so silhouettes never form smooth cotton balls.
    const x = cue.position.x + windX * age + Math.cos(angle) * spread * (0.6 + r4 * 0.8)
    const y = cue.position.y + riseSpeed * age + Math.sin(age * 5 + r5 * 6) * 0.03
    const z = cue.position.z + windZ * age + Math.sin(angle) * spread * (0.6 + r2 * 0.8)
    const baseSize = (0.18 + r2 * 0.22 + age * 0.26) * intensity
    const scaleX = baseSize * (0.75 + r4 * 0.85)
    const scaleY = baseSize * (0.6 + (1 - r4) * 0.75)
    const heightRatio = Math.min(1, age / Math.max(0.35, dur * 0.75))
    // Dense dark base (0.88-0.96 opacity right at impact) tapering raggedly at the plume tip.
    const opacity = Math.max(0.18, (0.95 - heightRatio * 0.42 - r5 * 0.07) * globalFade)
    const color = DARK_SMOKE_SHADES[i % DARK_SMOKE_SHADES.length]!
    puffs.push({
      x,
      y,
      z,
      scaleX,
      scaleY,
      rotationZ: r3 * Math.PI * 2 + age * (r1 - 0.5) * 1.8,
      color,
      opacity
    })
  }
  return { cueId: cue.id, origin: cue.position, puffs }
}
