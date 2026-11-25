import type { Entity, EntityTrack, Shot } from './types'

/** Old projects keep their existing mark-driven cancellation of skeletal travel. */
export function modelRootMotionUsesBlocking(track?: EntityTrack): boolean {
  return !!track?.marks.length && track.modelRootMotion !== 'clip'
}

/** Clips keep their file order. Missing names fall back to the first clip. */
export function selectModelClip<T extends { name: string }>(clips: readonly T[], name?: string): T | undefined {
  return clips.find((clip) => clip.name === name) ?? clips[0]
}

/** Effective clip start offset for an entity in a given shot (honoring continuation cuts). */
export function effectiveModelAnimationOffset(
  entity: Pick<Entity, 'id' | 'animationOffset'>,
  shot?: Pick<Shot, 'modelAnimationOffsets'> | null
): number {
  return shot?.modelAnimationOffsets?.[entity.id] ?? entity.animationOffset ?? 0
}

/** Offset is measured in clip seconds. A speed of zero freezes the clip. */
export function modelClipTime(shotTime: number, duration: number, offset = 0, speed = 1): number {
  const time = shotTime * speed + offset
  if (!(duration > 0) || !Number.isFinite(duration) || !Number.isFinite(time)) return 0
  const phase = time % duration
  return phase < 0 ? phase + duration : phase || 0
}

/** Convert raw GLB/FBX clip names like "Armature|Walk_Forward_01" into clean English words. */
export function humanizeClipName(clipName?: string): string {
  if (!clipName) return 'skeletal animation'
  const stripped = clipName
    .replace(/^.*\|/, '')
    .replace(/\b(?:mixamo\.com|armature|rig|root)\b/gi, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\d+\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped || 'skeletal animation'
}

/** Warn when actor marks cancel a clip's root displacement at a strongly mismatched travel speed. */
export function checkModelFootSliding(opts: {
  subjectName: string
  clipName: string
  clipRootSpeed: number
  legSpeeds: readonly number[]
}): string | undefined {
  const { subjectName, clipName, clipRootSpeed, legSpeeds } = opts
  if (legSpeeds.length === 0 || !(clipRootSpeed > 0.15)) return undefined
  for (const legSpeed of legSpeeds) {
    if (legSpeed < 0.05 && clipRootSpeed > 0.3) {
      return `${subjectName}: blocking holds position while clip "${clipName}" has ${clipRootSpeed.toFixed(2)} m/s root travel (cancelled root motion will slide feet in @Video1).`
    }
    if (legSpeed >= 0.05) {
      const mismatch = Math.abs(legSpeed - clipRootSpeed) / Math.max(legSpeed, clipRootSpeed)
      if (mismatch > 0.45) {
        return `${subjectName}: mark speed (${legSpeed.toFixed(2)} m/s) differs strongly from clip "${clipName}" root speed (${clipRootSpeed.toFixed(2)} m/s) — risk of foot sliding in @Video1.`
      }
    }
  }
  return undefined
}
