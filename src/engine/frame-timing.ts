import type { Shot } from './types'

export function shotFrameTiming({ duration, fps }: Pick<Shot, 'duration' | 'fps'>): {
  frameCount: number
  duration: number
  lastFrameTime: number
} {
  const frameCount = Math.max(1, Math.round(duration * fps))
  return { frameCount, duration: frameCount / fps, lastFrameTime: (frameCount - 1) / fps }
}

export function sceneFrameTiming(shots: readonly Shot[]): {
  shots: ({ shot: Shot; offset: number } & ReturnType<typeof shotFrameTiming>)[]
  duration: number
} {
  let duration = 0
  const entries = shots.map((shot) => {
    const timing = shotFrameTiming(shot)
    const entry = { shot, offset: duration, ...timing }
    duration += timing.duration
    return entry
  })
  return { shots: entries, duration }
}
