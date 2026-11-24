import { MOTION_PRESETS, type MotionPreset } from './motions'
import type { promptBeats } from './prompt-beats'
import type { VfxCue } from './types'

type Beats = ReturnType<typeof promptBeats>

const CATEGORY_BY_NAME = new Map<string, MotionPreset['category']>(MOTION_PRESETS.map(p => [p.name, p.category]))
const IMPACT_CATEGORIES = new Set<MotionPreset['category']>(['fight', 'stunt', 'sport'])
const STEPPING_GAITS = new Set(['walk', 'jog', 'run', 'crouch'])

function seconds(time: number): string {
  return Math.abs(time - Math.round(time * 10) / 10) < 1e-6 ? time.toFixed(1) : time.toFixed(3)
}

/**
 * Weight, contact and atmosphere lines for the Marcos prompt. Video generators
 * drift toward floating, sliding subjects and "sticker" effects; these lines
 * state the physical behaviour the blocking implies.
 */
export function physicsLines(
  beats: Beats,
  names: readonly string[],
  fog: number,
  vfxCues?: readonly VfxCue[]
): string[] {
  const lines = ['Real weight and gravity: nothing floats or slides; bodies accelerate and decelerate naturally.']
  const stepping = new Set<number>()
  for (const [index, beat] of beats.entries()) {
    for (const [i, actor] of beat.actors.entries()) {
      const name = names[i]
      if (!name) continue
      if (actor.travel && actor.gait && STEPPING_GAITS.has(actor.gait)) {
        if (!stepping.has(i)) lines.push(`${name}: every footstep plants with weight; feet stay locked to the ground while in contact.`)
        stepping.add(i)
        const next = beats[index + 1]?.actors[i]
        if (next && !next.travel && !next.motion) lines.push(`${name} slows over the last steps and settles their weight when stopping at ${seconds(beat.end)} s.`)
      }
      const category = actor.motion ? CATEGORY_BY_NAME.get(actor.motion) : undefined
      if (category && IMPACT_CATEGORIES.has(category)) {
        lines.push(`${seconds(beat.start)}-${seconds(beat.end)} s: ${name}'s ${actor.motion} lands with weight; the environment reacts at the contact point in the same frame [EDIT: dust, debris, water or cloth].`)
      }
    }
  }
  for (const cue of [...(vfxCues ?? [])].sort((a, b) => a.time - b.time)) {
    const context = cue.label ? ` (${cue.label})` : ''
    if (cue.kind === 'flash') {
      lines.push(`At ${seconds(cue.time)} s${context}: brief white-to-orange impact flash erupts at the exact contact point in @Video1.`)
    } else if (cue.kind === 'smoke') {
      lines.push(`From ${seconds(cue.time)} s${context}: dense dark ragged smoke rises directly from the impact point and drifts with the wind (no flat grey cotton spheres).`)
    } else if (cue.kind === 'cameraJolt') {
      lines.push(`At ${seconds(cue.time)} s${context}: sharp physical camera jolt synced to the exact frame of impact, damping out over ${seconds(cue.duration)} s.`)
    }
  }
  if (fog > 0) lines.push('Atmospheric perspective: distant elements lose contrast and detail and shift toward the haze color.')
  return lines
}
