import { cinematographyPreflightWarnings, subjectLabel } from '@engine/cinematography'
import { markDepartureTime } from '@engine/evaluate'
import { shotFrameTiming } from '@engine/frame-timing'
import { checkModelFootSliding } from '@engine/model-animation'
import { Path } from '@engine/path'
import type { GeneratorProfile } from '@engine/profiles'
import { generatePrompt } from '@engine/prompt'
import { excludesVoiceover, MARCOS_REFERENCE } from '@engine/prompt-marcos'
import { continuityAssignments, imageGuidePrompt, shotReelBrief } from '@engine/reel'
import { sanitizeName } from '@engine/strings'
import type { Scene, Shot } from '@engine/types'
import { getSceneManager } from './scene-access'

export interface ShotPreflight {
  shotId: string
  shot: string
  profileId: string
  errors: string[]
  warnings: string[]
}

export interface PreparedShot {
  report: ShotPreflight
  cleanVideo: string | null
  prompt: string
  imagePrompt?: string
}

export async function prepareShotExports(
  scene: Scene, shots: Shot[], profile: GeneratorProfile, clean: boolean, projectFolder: string
): Promise<PreparedShot[]> {
  const marcos = profile.id === 'seedance-2.5-marcos'
  const checks = new Map<string, Promise<boolean>>()
  const cards = new Set(scene.continuity?.map(card => card.id))
  function readable(path: string): Promise<boolean> {
    let check = checks.get(path)
    if (!check) {
      check = window.blockout.checkProjectFile(projectFolder, path).catch(() => false)
      checks.set(path, check)
    }
    return check
  }
  return Promise.all(shots.map(async (shot) => {
    const report: ShotPreflight = { shotId: shot.id, shot: shot.name, profileId: profile.id, errors: [], warnings: [] }
    const timing = shotFrameTiming(shot)
    if (!profile.aspects.includes(shot.aspect)) {
      report.errors.push(`Aspect ${shot.aspect} is unavailable for ${profile.name} (supported: ${profile.aspects.join(', ')}).`)
    }
    if (profile.maxDuration !== undefined && timing.duration > profile.maxDuration) {
      report.errors.push(`Exported duration ${timing.duration.toFixed(3)} s exceeds ${profile.name}'s ${profile.maxDuration} s limit.`)
    }
    for (const id of shot.continuityIds ?? []) {
      if (!cards.has(id)) report.errors.push(`Assigned continuity card ${id} is missing.`)
    }
    const references = continuityAssignments(scene, shot).map(ref => ({ path: ref.path, label: ref.tag }))
    if (shot.referenceVideo) references.push({ path: shot.referenceVideo.path, label: 'video underlay' })
    const available = await Promise.all(references.map(ref => readable(ref.path)))
    for (const [index, ref] of references.entries()) {
      if (!available[index]) report.errors.push(`Cannot read ${ref.label} reference: ${ref.path}.`)
    }
    const cleanVideo = clean ? (marcos ? MARCOS_REFERENCE : `${sanitizeName(shot.name)}_reference.mp4`) : null
    const prompt = generatePrompt(scene, shot, profile, cleanVideo)
    const imagePrompt = marcos ? imageGuidePrompt(scene, shot) : undefined
    for (const [file, content] of [['prompt.txt', prompt], ['prompt_imagen.txt', imagePrompt]] as const) {
      const edits = new Set(content?.match(/\[EDIT\b[^\]\r\n]*\]/gi))
      for (const edit of edits) report.warnings.push(`${file}: ${edit}`)
    }
    if (marcos && shotReelBrief(scene, shot).voice.length > 0 && excludesVoiceover(shot.promptSettings?.exclusions)) {
      report.warnings.push('Voiceover cues exist in locucion.srt, but shot exclusions suppress voiceover/dialogue in prompt.txt.')
    }
    if (marcos) {
      report.warnings.push(...cinematographyPreflightWarnings(scene, shot))
    }
    const manager = getSceneManager()
    const take = scene.blocking.find(b => b.id === shot.blockingTakeId)
    if (manager && take) {
      for (const track of take.tracks) {
        if (track.marks.length === 0) continue
        const entity = scene.entities.find(e => e.id === track.entityId)
        if (!entity?.sourceFile || entity.excludeFromExport) continue
        if (entity.footLock && manager.modelFootLockAvailable?.(entity.id)) continue
        const rootInfo = manager.modelRootMotion(entity.id)
        if (!rootInfo) continue
        const sorted = [...track.marks].sort((a, b) => a.time - b.time)
        const legSpeeds: number[] = []
        if (sorted.length === 1) {
          legSpeeds.push(0)
        } else {
          for (let i = 0; i < sorted.length - 1; i++) {
            const from = sorted[i]!, to = sorted[i + 1]!
            const depart = markDepartureTime(from, to)
            const dt = Math.max(0.001, to.time - depart)
            const len = new Path([from.position, ...(to.via ?? []), to.position]).length
            legSpeeds.push(len / dt)
          }
        }
        const sliding = checkModelFootSliding({
          subjectName: subjectLabel(scene, entity),
          clipName: rootInfo.clipName,
          clipRootSpeed: rootInfo.rootSpeed,
          legSpeeds
        })
        if (sliding) report.warnings.push(sliding)
      }
    }
    return { report, cleanVideo, prompt, imagePrompt }
  }))
}

export function preflightError(reports: ShotPreflight[]): string | undefined {
  const failed = reports.filter(report => report.errors.length)
  if (failed.length) return `Package preflight failed:\n${failed.map(report => `${report.shot}: ${report.errors.join(' ')}`).join('\n')}`
  return undefined
}
