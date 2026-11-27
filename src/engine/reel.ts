import { ASPECT_RATIOS } from './camera'
import { screenDescription, shotLocationLight, subjectLabel } from './cinematography'
import { ShotEvaluator } from './evaluate'
import { sceneFrameTiming, shotFrameTiming } from './frame-timing'
import type { AspectId, ContinuityCard, ContinuityRole, ReelLayer, Scene, Shot, TimedReelText } from './types'

export const MARCOS_GUIDES = { first: 'guia_primer_cuadro.png', last: 'guia_ultimo_cuadro.png' }
export const MARCOS_STRIP_GUIDE = 'guia_tira_480p.jpg'

export function stripCellDims(aspect: AspectId): { width: number; height: number } {
  const width = Math.max(2, Math.round((480 * ASPECT_RATIOS[aspect]) / 2) * 2)
  return { width, height: 480 }
}

export function stripSampleTimes(scene: Scene, shot: Shot, count = 6): number[] {
  const n = Math.max(2, Math.trunc(count))
  const { frameCount, lastFrameTime } = shotFrameTiming(shot)
  if (frameCount <= 1 || lastFrameTime <= 0) return Array.from({ length: n }, () => 0)
  const snapFrame = (t: number): number =>
    Math.min(lastFrameTime, Math.max(0, Math.round(t * shot.fps) / shot.fps))
  const slots = Array.from({ length: n }, (_, i) => snapFrame((lastFrameTime * i) / (n - 1)))

  const take = scene.blocking.find(b => b.id === shot.blockingTakeId)
  const critical = [
    ...(shot.vfxCues?.map(c => c.time) ?? []),
    ...(take?.tracks.flatMap(tr => tr.marks.filter(m => m.visible !== undefined).map(m => m.time)) ?? []),
    ...(take?.tracks.flatMap(tr => tr.marks.map(m => m.time)) ?? []),
    ...shot.camera.marks.map(m => m.time)
  ]
    .map(snapFrame)
    .filter(t => t > 0 && t < lastFrameTime)

  const maxShift = (lastFrameTime / (n - 1)) * 0.45
  const claimed = new Set<number>()
  for (const target of critical) {
    let bestSlot = -1
    let bestDist = Infinity
    for (let k = 1; k < n - 1; k++) {
      if (claimed.has(k)) continue
      const dist = Math.abs(slots[k]! - target)
      if (dist <= maxShift && target > slots[k - 1]! + 1e-6 && target < slots[k + 1]! - 1e-6 && dist < bestDist) {
        bestDist = dist
        bestSlot = k
      }
    }
    if (bestSlot > 0) {
      slots[bestSlot] = target
      claimed.add(bestSlot)
    }
  }
  return slots
}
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
  const cues = [...(scene.reel?.[kind] ?? [])]
  for (const { shot, offset, duration } of sceneFrameTiming(scene.shots).shots) {
    cues.push(...(shot.reel?.[kind] ?? []).filter(c => c.start < duration && c.end > 0).map(c => ({ ...c, start: offset + Math.max(0,c.start), end: offset + Math.min(duration,c.end) })))
  }
  return cues
}
export function shotCues(scene: Scene, shot: Shot, kind: 'texts' | 'voice'): TimedReelText[] {
  const { duration } = shotFrameTiming(shot)
  const offset = sceneFrameTiming(scene.shots).shots.find(entry => entry.shot.id === (shot.draftOf ?? shot.id))?.offset ?? 0
  const global = (scene.reel?.[kind] ?? []).map(c => ({ ...c, start: c.start - offset, end: c.end - offset }))
  return [...(shot.reel?.[kind] ?? []), ...global]
    .filter(c => c.start < duration && c.end > 0)
    .map(c => ({ ...c, start: Math.max(0, c.start), end: Math.min(duration, c.end) }))
}

export function shotReelBrief(scene: Scene, shot: Shot): ReelLayer {
  return {
    hook: shot.reel?.hook?.trim() || scene.reel?.hook?.trim() || '',
    texts: shotCues(scene, shot, 'texts').filter(cue => cue.text.trim() && cue.end > cue.start).sort((a, b) => a.start - b.start),
    voice: shotCues(scene, shot, 'voice').filter(cue => cue.text.trim() && cue.end > cue.start).sort((a, b) => a.start - b.start),
    music: shot.reel?.music?.trim() || scene.reel?.music?.trim() || '',
    ambience: shot.promptSettings?.sound?.trim() || shot.reel?.ambience?.trim() || scene.reel?.ambience?.trim() || ''
  }
}

function selectedCards(scene: Scene, shot: Shot): ContinuityCard[] {
  return (scene.continuity ?? []).filter(c => shot.continuityIds?.includes(c.id))
}

function cardTarget(scene: Scene, card: ContinuityCard): string | undefined {
  const subject = card.entityId ? scene.entities.find(e => e.id === card.entityId && !e.excludeFromExport) : undefined
  if (subject) return subjectLabel(scene, subject)
  if (card.role !== 'identity' && card.role !== 'wardrobe') return undefined
  return '[EDIT: choose the subject for this continuity card]'
}

export interface ContinuityAssignment { tag: string; path: string; role: ContinuityRole; target?: string }

export function continuityAssignments(scene: Scene, shot: Shot): ContinuityAssignment[] {
  return selectedCards(scene, shot).flatMap(card => {
    const target = cardTarget(scene, card)
    return card.images.map(path => ({ path, role: card.role, ...(target && { target }) }))
  }).map((ref, i) => ({ ...ref, tag: `@Image${i + 1}` }))
}

export const CONTINUITY_ROLES: readonly ContinuityRole[] = [
  'identity', 'wardrobe', 'location', 'props', 'lighting', 'firstFrame', 'lastFrame'
]

export function continuityReferencePurpose(ref: ContinuityAssignment): string {
  if (ref.role === 'firstFrame') return 'exact opening frame; match its composition, location, light and colors'
  if (ref.role === 'lastFrame') return 'exact ending frame; land smoothly on its composition, location, light and colors'
  return `${ref.role} only${ref.target ? ` for ${ref.target}` : ''}`
}

export function continuityPromptLines(scene: Scene, shot: Shot): string[] {
  const cards = selectedCards(scene, shot)
  const lines = continuityAssignments(scene, shot).map(ref => {
    if (ref.role === 'firstFrame') {
      return `Start frame = ${ref.tag} (${ref.path}): ${continuityReferencePurpose(ref)}.`
    }
    if (ref.role === 'lastFrame') {
      return `End frame = ${ref.tag} (${ref.path}): ${continuityReferencePurpose(ref)}.`
    }
    if (ref.role === 'identity' || ref.role === 'wardrobe') {
      return `${ref.tag} = ${ref.path}: ${continuityReferencePurpose(ref)}. Ignore its studio background, panels, labels and repeated views; it shows one person.`
    }
    return `${ref.tag} = ${ref.path}: ${continuityReferencePurpose(ref)}.`
  })
  // Several views of one place (e.g. eye level + aerial) describe appearance; the motion reference owns the layout.
  const locations = continuityAssignments(scene, shot).filter(ref => ref.role === 'location')
  if (locations.length >= 2) {
    lines.push(`${locations.map(ref => ref.tag).join(' and ')} show the same location from different angles: use them for appearance only; the motion reference decides layout, geometry, proportions and framing.`)
  }
  for (const card of cards) {
    const target = cardTarget(scene, card)
    if (card.notes.trim()) lines.push(`${card.role} instructions${target ? ` for ${target}` : ''}: ${card.notes.trim()}`)
    else if (!card.images.length) lines.push(`[EDIT: add instructions or an image to the ${card.role} continuity card${target ? ` for ${target}` : ''}.]`)
  }
  const knownIds = new Set(cards.map(card => card.id))
  for (const id of shot.continuityIds ?? []) {
    if (!knownIds.has(id)) lines.push(`[EDIT: replace missing continuity card ${id}.]`)
  }
  return lines
}

export function identityLockLines(scene: Scene, shot: Shot): string[] {
  const byTarget = new Map<string, { tags: string[]; hasIdentity: boolean }>()
  for (const ref of continuityAssignments(scene, shot)) {
    if ((ref.role !== 'identity' && ref.role !== 'wardrobe') || !ref.target || ref.target.startsWith('[EDIT:')) continue
    const entry = byTarget.get(ref.target) ?? { tags: [], hasIdentity: false }
    if (!entry.tags.includes(ref.tag)) entry.tags.push(ref.tag)
    if (ref.role === 'identity') entry.hasIdentity = true
    byTarget.set(ref.target, entry)
  }
  return [...byTarget.entries()].map(([target, { tags, hasIdentity }]) =>
    hasIdentity
      ? `Keep ${target}'s face, hair and wardrobe identical to ${tags.join(' and ')} in every frame. Show exactly one ${target}.`
      : `Keep ${target}'s wardrobe identical to ${tags.join(' and ')} in every frame.`
  )
}

export function findShotOrDraft(scene: Scene | undefined, shotId: string | null | undefined): Shot | undefined {
  if (!scene || !shotId) return undefined
  return scene.shots.find(s => s.id === shotId) ?? scene.drafts?.find(s => s.id === shotId)
}

export function activeVariant(shot: Shot): NonNullable<Shot['variants']>[number] | undefined {
  return shot.variants?.find(v => v.id === shot.activeVariantId)
}
export function variantEdgeDims(aspect: AspectId, baseWidth = 360): { width: number; height: number } {
  const width = Math.max(2, Math.round(baseWidth / 2) * 2)
  const height = Math.max(2, Math.round((width / ASPECT_RATIOS[aspect]) / 2) * 2)
  return { width, height }
}
export function splicePair(scene: Scene, shot: Shot): [Shot,Shot] | null {
  const i = scene.shots.findIndex(s => s.id === (shot.draftOf ?? shot.id))
  return i > 0 ? [scene.shots[i-1]!,shot] : null
}

export function imageGuidePrompt(scene: Scene, shot: Shot): string {
 const evaluator = new ShotEvaluator(scene,shot)
 const { lastFrameTime } = shotFrameTiming(shot)
 const describe = (t: number): string => `At ${t.toFixed(3)} s: ${shot.aspect} frame. ${screenDescription(scene,shot,evaluator.evaluate(t))}`
 return ['STILL IMAGE GUIDES - '+shot.name,'Create the first and last stills separately using the attached guide images for composition and subject placement only. Preserve appearance from the assigned real references; never infer identity from the grey-box models.',
 `FIRST FRAME - ${MARCOS_GUIDES.first}`,describe(0),
 `LAST FRAME - ${MARCOS_GUIDES.last}`,describe(lastFrameTime),
 shotLocationLight(scene, shot),
 ...continuityPromptLines(scene, shot),
 'No readable text, logos, added people or animals. Keep the exact framing, subject positions and light continuity.'].join('\n\n')
}
