/** Clips keep their file order. Missing names fall back to the first clip. */
export function selectModelClip<T extends { name: string }>(clips: readonly T[], name?: string): T | undefined {
  return clips.find((clip) => clip.name === name) ?? clips[0]
}

/** Offset is measured in clip seconds. A speed of zero freezes the clip. */
export function modelClipTime(shotTime: number, duration: number, offset = 0, speed = 1): number {
  const time = shotTime * speed + offset
  if (!(duration > 0) || !Number.isFinite(duration) || !Number.isFinite(time)) return 0
  const phase = time % duration
  return phase < 0 ? phase + duration : phase || 0
}
