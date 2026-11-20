import { ShotEvaluator } from './evaluate'
import type { ReelLayer, Scene, Shot, TimedReelText } from './types'
export const emptyReel = (): ReelLayer => ({ hook: '', texts: [], voice: [], music: '', ambience: '' })
export function wordsPerSecond(cue: TimedReelText): number {
  return cue.text.trim() ? cue.text.trim().split(/\s+/u).length / Math.max(0.001, cue.end - cue.start) : 0
}
function stamp(t: number): string {
  const ms = Math.round(Math.max(0, t) * 1000)
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}
export function toSrt(cues: TimedReelText[], duration: number): string {
  return cues.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > Math.max(0, c.start) && c.start < duration && c.text.trim()).sort((a,b) => a.start-b.start).map((c,i) => `${i+1}\n${stamp(c.start)} --> ${stamp(Math.min(duration,c.end))}\n${c.text.trim()}\n`).join('\n')
}
export function sceneCues(scene: Scene, kind: 'texts' | 'voice'): TimedReelText[] {
  let offset = 0
  const cues = [...(scene.reel?.[kind] ?? [])]
  for (const shot of scene.shots) {
    cues.push(...(shot.reel?.[kind] ?? []).filter(c => c.start < shot.duration && c.end > 0).map(c => ({ ...c, start: offset + Math.max(0,c.start), end: offset + Math.min(shot.duration,c.end) })))
    offset += shot.duration
  }
  return cues
}
export function shotCues(scene: Scene, shot: Shot, kind: 'texts' | 'voice'): TimedReelText[] {
  const offset = scene.shots.slice(0,scene.shots.indexOf(shot)).reduce((n,s) => n+s.duration,0)
  return [...(shot.reel?.[kind] ?? []), ...(scene.reel?.[kind] ?? []).filter(c => c.end > offset && c.start < offset+shot.duration).map(c => ({...c,start:Math.max(0,c.start-offset),end:Math.min(shot.duration,c.end-offset)}))]
}

export function continuityAssignments(scene: Scene, shot: Shot): { tag: string; path: string; role: string; notes: string }[] {
  return (scene.continuity ?? []).filter(c => shot.continuityIds?.includes(c.id)).flatMap(c => c.images.map(path => ({ path, role: c.role, notes: c.notes }))).map((ref,i) => ({...ref,tag:`@Image${i+1}`}))
}

export function activeVariant(shot: Shot): NonNullable<Shot['variants']>[number] | undefined {
  return shot.variants?.find(v => v.id === shot.activeVariantId)
}
export function splicePair(scene: Scene, shot: Shot): [Shot,Shot] | null {
  const i = scene.shots.findIndex(s => s.id === shot.id)
  return i > 0 ? [scene.shots[i-1]!,shot] : null
}

export function imageGuidePrompt(scene: Scene, shot: Shot): string {
 const evaluator = new ShotEvaluator(scene,shot)
 const describe = (t: number): string => {
  const state=evaluator.evaluate(t),cam=state.camera
  const point=(p:{x:number;y:number;z:number}):string=>`(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) meters`
  return `At ${t.toFixed(3)} s: ${shot.aspect} frame, ${cam.focalLength.toFixed(0)}mm lens; camera at ${point(cam.position)}, pan ${(cam.pan*180/Math.PI).toFixed(1)} degrees, tilt ${(cam.tilt*180/Math.PI).toFixed(1)} degrees. Subjects: ${state.entities.map(e=>`${scene.entities.find(s=>s.id===e.entityId)?.name ?? e.entityId} at ${point(e.position)}, facing ${(e.heading*180/Math.PI).toFixed(1)} degrees`).join('; ') || 'empty set'}.`
 }
 return ['STILL IMAGE GUIDES ? '+shot.name,'Create the first and last stills separately using the attached guide images for composition and subject placement only. Preserve appearance from the assigned real references; never infer identity from the grey-box models.',
 'FIRST FRAME ? guia_primer_cuadro.png',describe(0),
 'LAST FRAME ? guia_ultimo_cuadro.png',describe(Math.max(0,shot.duration-1/shot.fps)),
 `Lighting: ${scene.environment.lighting}; key/sun azimuth ${scene.environment.sunAzimuth.toFixed(2)} radians, elevation ${scene.environment.sunElevation.toFixed(2)} radians; fog ${scene.environment.fog.toFixed(2)}.`,
 ...continuityAssignments(scene,shot).map(r=>`${r.tag} = ${r.path}: ${r.role}. ${r.notes}`),
 'No readable text, logos, added people or animals. Keep the exact framing, subject positions and light continuity.'].join('\n\n')
}
