import { continuityAssignments } from './reel'
/** Mark-derived motion instructions; no appearance is inferred from grey-box actors. */
import { assetSpec } from './assets'
import { ShotEvaluator } from './evaluate'
import { CAMERA_MOVE_PRESETS } from './camera-moves'
import type { Scene, Shot, V3 } from './types'

const point = (p: V3): string => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) m`
const distance = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

export function generateMarcosPrompt(scene: Scene, shot: Shot): string {
  const take = scene.blocking.find((b) => b.id === shot.blockingTakeId)
  const subjects = scene.entities.filter((e) => e.label || take?.tracks.some((t) => t.entityId === e.id) || assetSpec(e.assetId).category === 'people')
  const times = new Set([0, shot.duration])
  for (const mark of [...shot.camera.marks, ...(take?.tracks.flatMap((t) => t.marks) ?? [])]) {
    if (mark.time > 0 && mark.time < shot.duration) times.add(mark.time)
    if (mark.hold > 0 && mark.time + mark.hold > 0 && mark.time + mark.hold < shot.duration) times.add(mark.time + mark.hold)
  }
  const boundaries = [...times].sort((a, b) => a - b)
  const evaluator = new ShotEvaluator(scene, shot)
  const move = CAMERA_MOVE_PRESETS.find((p) => p.id === shot.camera.movePresetId)?.name
  const lines = [shot.name.toUpperCase(),
    `Target output: one ${shot.duration.toFixed(1)}-second reel, ${shot.aspect}, 1 shot (shot ${scene.shots.indexOf(shot) + 1} of ${scene.shots.length} in the scene).`,
    'Reference assignments',
    '@Video1 = reference.mp4: camera movement, framing, subject blocking and timing only. Do not copy placeholder appearance.',
    continuityAssignments(scene,shot).map(r => `${r.tag} = ${r.path}: ${r.role} only. ${r.notes}`).join('\n') || shot.promptSettings?.references || subjects.map((e, i) => `@Image${i + 1} = [EDIT: reference file for ${e.label?.text || e.name}]; defines identity, wardrobe and appearance only.`).join('\n') || '@Image1 = [EDIT: scene appearance reference].',
    'Coordinates: meters; +X right, -Z forward. Headings in degrees.']
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1]!, end = boundaries[i]!
    const a = evaluator.evaluate(start), b = evaluator.evaluate(end)
    const cameraMoves = distance(a.camera.position, b.camera.position) > 0.001
    const turns = Math.abs(a.camera.pan - b.camera.pan) + Math.abs(a.camera.tilt - b.camera.tilt) > 0.001
    const action = cameraMoves ? 'Move camera' : turns ? 'Pan/tilt camera' : 'Hold camera'
    lines.push(`${start.toFixed(1)}-${end.toFixed(1)} s | ${shot.name} / ${move || action}`)
    lines.push(`${action}${move ? ` using ${move}` : ''} from ${point(a.camera.position)} to ${point(b.camera.position)}; lens ${a.camera.focalLength.toFixed(0)}mm to ${b.camera.focalLength.toFixed(0)}mm. End camera pan ${(b.camera.pan * 180 / Math.PI).toFixed(1)}?, tilt ${(b.camera.tilt * 180 / Math.PI).toFixed(1)}?.`)
    for (const entity of subjects) {
      const from = a.entities.find((e) => e.entityId === entity.id)!
      const to = b.entities.find((e) => e.entityId === entity.id)!
      const sample = evaluator.evaluate((start + end) / 2).entities.find((e) => e.entityId === entity.id)!
      const moving = distance(from.position, to.position) > 0.001 || sample.speed > 0.001
      const verbs = { walk: 'walks', jog: 'jogs', run: 'runs', crouch: 'crouches', stand: 'stands', sit: 'sits', lie: 'lies down', gesture: 'gestures', fall: 'falls' }
      const verb = moving ? verbs[sample.gait] : verbs[sample.gait] === 'stands' || ['walk', 'jog', 'run'].includes(sample.gait) ? 'holds position' : verbs[sample.gait]
      lines.push(`${entity.label?.text || entity.name} ${verb} from ${point(from.position)} to ${point(to.position)}. End state: at ${point(to.position)}, facing ${(to.heading * 180 / Math.PI).toFixed(1)}?${to.joints ? ', holds the marked joint pose' : ''}.`)
    }
  }
  lines.push('Sound', [shot.promptSettings?.sound, shot.reel?.ambience || scene.reel?.ambience, shot.reel?.music || scene.reel?.music].filter(Boolean).join('\n') || '[EDIT: ambience, dialogue and music.]', `No ${shot.promptSettings?.exclusions || '[EDIT: unwanted people, objects, text and effects].'}`)
  return lines.join('\n\n')
}
