import { CAMERA_MOVE_PRESETS } from './camera-moves'
import { promptSubjects, screenDescription, shotLocationLight, subjectLabel, subjectSilhouetteMapLine } from './cinematography'
import { ShotEvaluator } from './evaluate'
import { shotFrameTiming } from './frame-timing'
import { actorActions, promptBeats } from './prompt-beats'
import { physicsLines } from './prompt-physics'
import { continuityAssignments, continuityPromptLines, identityLockLines, shotReelBrief } from './reel'
import type { Scene, Shot } from './types'

export const MARCOS_REFERENCE = 'reference.mp4'
export const MARCOS_REFERENCE_PURPOSE = 'camera movement, framing, subject position and timing only'

function seconds(time: number): string {
  return Math.abs(time - Math.round(time * 10) / 10) < 1e-6 ? time.toFixed(1) : time.toFixed(3)
}

export function normalizeExclusions(raw?: string): string {
  const cleaned = raw?.trim().replace(/^(?:no[\s,:;]+)+/i, '').trim()
  return cleaned || '[EDIT: unwanted people, objects, text and effects].'
}

const VOICEOVER_EXCLUSION_CLAUSE = /^(?:no\s+|any\s+|all\s+)?(?:spoken\s+)?(?:voiceover|voice-over|narration|dialogue|voice|speech)s?$/i

export function excludesVoiceover(raw?: string): boolean {
  if (!raw?.trim()) return false
  return normalizeExclusions(raw)
    .split(/(?:[,;.]|\b(?:and|or)\b)+/i)
    .some(clause => VOICEOVER_EXCLUSION_CLAUSE.test(clause.trim()))
}

export function generateMarcosPrompt(scene: Scene, shot: Shot, reference: string | null = MARCOS_REFERENCE): string {
  const evaluator = new ShotEvaluator(scene, shot)
  // Rig shake remains in the endpoint framing. Beat changes follow the authored camera path.
  const blockingEvaluator = shot.camera.rigIntensity > 0
    ? new ShotEvaluator(scene, { ...shot, camera: { ...shot.camera, rigIntensity: 0 } })
    : evaluator
  const timing = shotFrameTiming(shot)
  const subjects = promptSubjects(scene, shot)
  const names = subjects.map(subject => subjectLabel(scene, subject))
  const lead = subjects.find(e => e.id === shot.camera.trackEntityId) ?? subjects[0]
  const leadName = lead ? subjectLabel(scene, lead) : 'the subject'
  const preset = CAMERA_MOVE_PRESETS.find(p => p.id === shot.camera.movePresetId)
  const beats = promptBeats(scene, shot, subjects, lead, blockingEvaluator, timing.lastFrameTime, timing.duration, preset?.category === 'orbit & arc')
  const explicitStillness = /\b(freeze[- ]?frame|frozen|statue|motionless)\b/i.test(
    `${shot.notes ?? ''} ${shot.promptSettings?.scene ?? ''}`
  )
  const actions = actorActions(beats, names, subjects, explicitStillness)
  const title = shot.notes?.trim().split('\n')[0] || `${names[0] || 'Scene'} - ${preset?.name || 'Camera study'}`
  const continuity = continuityPromptLines(scene, shot)
  const reel = shotReelBrief(scene, shot)
  const references = continuityAssignments(scene, shot).length ? [] : [shot.promptSettings?.references?.trim() ||
    (names.length ? names.map((name, i) => `@Image${i + 1} = [EDIT: reference file for ${name}]; defines identity, wardrobe and appearance only.`).join('\n') : '@Image1 = [EDIT: scene appearance reference].')]
  const silhouetteMap = reference ? subjectSilhouetteMapLine(scene, shot) : undefined
  const lines = [title, `Target output: one ${seconds(timing.duration)}-second live-action reel, ${shot.aspect}, one continuous shot.`,
    'Reference assignments',
    reference
      ? `@Video1 = ${reference}: ${MARCOS_REFERENCE_PURPOSE}. Do not copy its placeholder mannequin, grey-box buildings, flat surfaces or darkness.`
      : '[EDIT: attach a motion reference as @Video1.]',
    ...(silhouetteMap ? [silhouetteMap] : []),
    ...continuity, ...references, 'Scene', shotLocationLight(scene, shot)]
  if (reel.hook) lines.push(`Opening hook (creative direction): ${reel.hook}`)

  for (const [index, { start, end, camera }] of beats.entries()) {
    const a = evaluator.evaluate(start), b = evaluator.evaluate(Math.min(end, timing.lastFrameTime))
    const cameraLabel = camera.follow ? 'Tracking shot' : camera.settle ? 'Camera settle' : camera.travel ? preset?.name || 'Moving camera' : camera.turn ? 'Reframe' : camera.zoom ? 'Zoom' : 'Locked-off'
    let movement = 'The camera holds its position and angle'
    if (camera.orbit) {
      movement = `The camera orbits ${Math.round(Math.abs(camera.orbit) * 180 / Math.PI)}° ${camera.orbit < 0 ? 'right' : 'left'} around ${leadName}`
    } else if (camera.follow === 'behind') {
      movement = `The camera tracks from behind ${leadName}, following the direction of travel`
    } else if (camera.follow === 'front') {
      movement = `The camera leads ${leadName} from the front, travelling ahead of the subject`
    } else if (camera.follow === 'side') {
      movement = `The camera tracks alongside ${leadName}, parallel to the direction of travel`
    } else if (camera.settle) {
      movement = 'The camera gently glides to a settle'
    } else if (camera.travel) {
      movement = 'The camera travels along the reference path'
    } else if (camera.turn) {
      const moves = [Math.abs(camera.turn.x) > 0.0001 && 'pans', Math.abs(camera.turn.y) > 0.0001 && 'tilts', Math.abs(camera.turn.z) > 0.0001 && 'rolls']
      movement = `The camera ${moves.filter(Boolean).join(' and ')} to reframe`
    }
    if (camera.zoom) movement += `, changing from ${a.camera.focalLength.toFixed(0)}mm to ${b.camera.focalLength.toFixed(0)}mm`
    const ending = index === beats.length - 1 ? `Final exported frame at ${timing.lastFrameTime.toFixed(3)} s` : 'End on'
    lines.push(`${seconds(start)}-${seconds(end)} s | ${[cameraLabel, ...actions[index]!].join(' / ')}`,
      `Start on: ${screenDescription(scene, shot, a)} ${movement}. ${ending}: ${screenDescription(scene, shot, b)}`)
  }

  if (reference) {
    lines.push('Camera fidelity', [
      'Match each movement of @Video1 in timing, viewing direction, camera height, roll and subject size, without adding extra moves or flourishes.',
      'Foreground objects briefly hide the subjects only where they do in @Video1, then reveal them as the camera continues.'
    ].join('\n'))
  }

  lines.push('Physics and contact',physicsLines(beats, names, (shot.environment ?? scene.environment).fog, shot.vfxCues).join('\n'))

  const exclusions = normalizeExclusions(shot.promptSettings?.exclusions)
  const sound = reel.ambience || '[EDIT: ambient sound.]'
  const music = /\bmusic\b/i.test(exclusions) ? '' : reel.music
  const voice = excludesVoiceover(shot.promptSettings?.exclusions) ? '' : reel.voice.map(c => `Voiceover ${seconds(c.start)}-${seconds(c.end)} s: ${c.text.trim()}`).join('\n')
  lines.push('Sound', [sound, music, voice].filter(Boolean).join('\n'), `No ${exclusions}`)
  const locks = identityLockLines(scene, shot)
  if (locks.length > 0) lines.push(locks.join('\n'))
  return lines.join('\n\n')
}
