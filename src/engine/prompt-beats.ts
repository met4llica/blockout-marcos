import { assetSpec } from './assets'
import { activeActorNotes } from './cinematography'
import { markDepartureTime, ShotEvaluator } from './evaluate'
import { humanizeClipName } from './model-animation'
import { MOTION_PRESETS } from './motions'
import type { ActorMark, Entity, EntityState, MarkBase, Scene, Shot, ShotState, V3 } from './types'

type Follow = 'front' | 'behind' | 'side'
type CameraBeat = {
  travel?: V3
  turn?: V3
  zoom: number
  orbit: number
  follow?: Follow
  settle?: boolean
}
type ActorBeat = {
  travel?: V3
  gait?: EntityState['gait']
  idleGait?: EntityState['gait']
  turn: number
  pose: boolean
  motion?: string
  acting?: string
  visible: boolean
}
type Beat = { start: number; end: number; camera: CameraBeat; actors: ActorBeat[] }
const MOTION_NAMES = new Map(MOTION_PRESETS.map(preset => [preset.id, preset.name]))

const angleDelta = (a: number, b: number): number => Math.atan2(Math.sin(b - a), Math.cos(b - a))
const difference = (a: V3, b: V3): V3 => ({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z })
const length = ({ x, y, z }: V3): number => Math.hypot(x, y, z)
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z
const direction = (a: V3, b: V3): number => dot(a, b) / (length(a) * length(b))
const horizontal = (value: V3): V3 => ({ ...value, y: 0 })

function sameDirection(a?: V3, b?: V3): boolean {
  return a && b ? direction(a, b) > 0.7 : a === b
}

function motionAt(marks: readonly ActorMark[], time: number): string | undefined {
  const index = marks.findIndex(mark => mark.time > time)
  const to = marks[index]
  if (!to?.motionPresetId || index < 1 || time < markDepartureTime(marks[index - 1]!, to)) return undefined
  return MOTION_NAMES.get(to.motionPresetId)
}

function actorBeat(
  a: EntityState,
  b: EntityState,
  gait: EntityState['gait'],
  visible: boolean,
  motion?: string,
  acting?: string
): ActorBeat {
  if (!visible) {
    return { turn: 0, pose: false, visible: false, acting }
  }
  const displacement = difference(a.position, b.position)
  const turn = angleDelta(a.heading, b.heading)
  const turningInPlace = gait === 'stand' && Math.abs(turn) > 1e-7
  const travel = !turningInPlace && length(displacement) > 0.0001 ? displacement : undefined
  const joints = new Set([...Object.keys(a.joints ?? {}), ...Object.keys(b.joints ?? {})])
  return {
    travel,
    gait: travel ? gait : undefined,
    idleGait: !travel ? gait : undefined,
    turn: !travel && (turningInPlace || Math.abs(turn) > 0.002) ? Math.sign(turn) : 0,
    pose: [...joints].some(joint => Math.abs((b.joints?.[joint] ?? 0) - (a.joints?.[joint] ?? 0)) > 0.002),
    motion,
    acting,
    visible: true
  }
}

function cameraBeat(
  a: ShotState,
  b: ShotState,
  lead: Entity | undefined,
  orbit: boolean,
  previousFollow?: Follow
): CameraBeat {
  const from = a.camera, to = b.camera
  const displacement = difference(from.position, to.position)
  const rotation = { x: angleDelta(from.pan, to.pan), y: to.tilt - from.tilt, z: angleDelta(from.roll, to.roll) }
  const travel = length(displacement) > 0.0001 ? displacement : undefined
  const zoom = to.focalLength - from.focalLength
  const beat: CameraBeat = {
    travel,
    turn: !travel && length(rotation) > 0.0001 ? rotation : undefined,
    zoom: Math.abs(zoom) > 0.0001 ? Math.sign(zoom) : 0,
    orbit: 0
  }
  if (!lead || !travel) return beat

  const subjectStart = a.entities.find(entity => entity.entityId === lead.id)!
  const subjectEnd = b.entities.find(entity => entity.entityId === lead.id)!
  const startOffset = difference(subjectStart.position, from.position)
  const endOffset = difference(subjectEnd.position, to.position)
  if (orbit) {
    beat.orbit = angleDelta(Math.atan2(startOffset.x, startOffset.z), Math.atan2(endOffset.x, endOffset.z))
    return beat
  }

  const course = horizontal(difference(subjectStart.position, subjectEnd.position))
  const cameraCourse = horizontal(travel)
  const paceRatio = length(cameraCourse) / length(course)
  const offset = horizontal({ x: startOffset.x + endOffset.x, y: 0, z: startOffset.z + endOffset.z })
  const minPace = previousFollow ? 0.2 : 0.35
  const maxPace = previousFollow ? 5.5 : 2.85
  const minAlign = previousFollow ? 0.65 : 0.8
  if (length(course) > 0.0001 && length(offset) > 0.001 && paceRatio >= minPace && paceRatio <= maxPace && direction(course, cameraCourse) > minAlign) {
    const position = direction(course, offset)
    beat.follow = position > 0.6 ? 'front' : position < -0.6 ? 'behind' : 'side'
  }
  return beat
}

function compatible(a: Beat, b: Beat): boolean {
  const x = a.camera, y = b.camera
  if (x.follow !== y.follow || x.zoom !== y.zoom || !sameDirection(x.turn, y.turn)) return false
  if (x.orbit || y.orbit) {
    if (Math.sign(x.orbit) !== Math.sign(y.orbit)) return false
  } else if (!sameDirection(x.travel, y.travel)) return false
  return sameActorActions(a, b)
}

function sameActorActions(a: Beat, b: Beat): boolean {
  return a.actors.every((actor, i) => {
    const other = b.actors[i]!
    if (actor.visible !== other.visible) return false
    if (!actor.visible) return true
    if (actor.acting !== other.acting) return false
    if (actor.motion || other.motion) return actor.motion === other.motion
    return actor.gait === other.gait && actor.turn === other.turn && actor.pose === other.pose && sameDirection(actor.travel, other.travel)
  })
}

function mergeShortBeats(beats: Beat[], authoredTimes: ReadonlySet<number>, hasPreset: boolean): Beat[] {
  const duration = (beat: Beat): number => beat.end - beat.start
  for (let index = 0; index < beats.length;) {
    const beat = beats[index]!
    const explicitSpan = !hasPreset && authoredTimes.has(beat.start) && authoredTimes.has(beat.end)
    const minDuration = explicitSpan ? 0.35 : 0.5
    const neighbors = [index - 1, index + 1].filter(i => beats[i] && sameActorActions(beat, beats[i]!))
    if (duration(beat) >= minDuration || !neighbors.length) {
      index++
      continue
    }
    const neighbor = neighbors.reduce((a, b) => duration(beats[a]!) >= duration(beats[b]!) ? a : b)
    const other = beats[neighbor]!
    const camera = duration(other) >= duration(beat) ? other.camera : beat.camera
    index = Math.min(index, neighbor)
    beats.splice(index, 2, {
      ...other,
      start: Math.min(beat.start, other.start),
      end: Math.max(beat.end, other.end),
      camera: { ...camera, orbit: beat.camera.orbit + other.camera.orbit }
    })
    index = Math.max(0, index - 1)
  }
  return beats
}

export function promptBeats(
  scene: Scene,
  shot: Shot,
  subjects: Entity[],
  lead: Entity | undefined,
  evaluator: ShotEvaluator,
  lastFrameTime: number,
  duration: number,
  orbit: boolean
): Beat[] {
  const times = new Set([0, lastFrameTime])
  const take = scene.blocking.find(b => b.id === shot.blockingTakeId)
  const tracks = new Map(take?.tracks.map(track => [track.entityId, [...track.marks].sort((a, b) => a.time - b.time)]))
  const cameras = [...shot.camera.marks].sort((a, b) => a.time - b.time)
  const addTime = (time: number): void => {
    if (time > 0 && time < lastFrameTime) times.add(time)
  }
  for (const marks of [cameras, ...tracks.values()] satisfies MarkBase[][]) {
    for (let i = 0; i < marks.length; i++) {
      const mark = marks[i]!, next = marks[i + 1]
      addTime(mark.time)
      if (next) addTime(markDepartureTime(mark, next))
    }
  }
  // Sample between authored marks so curved paths and changing tracking angles can split a beat.
  const authored = [...times].sort((a, b) => a - b)
  for (let i = 1; i < authored.length; i++) {
    const start = authored[i - 1]!, span = authored[i]! - start
    const parts = Math.ceil(span * 12)
    for (let j = 1; j < parts; j++) times.add(start + span * j / parts)
  }

  const beats: Beat[] = []
  let previous: Beat | undefined
  let a = evaluator.evaluate(0)
  for (const [index, end] of [...times].sort((a, b) => a - b).entries()) {
    if (index === 0 && lastFrameTime > 0) continue
    const start = a.time, b = evaluator.evaluate(end)
    const middle = evaluator.evaluate((start + end) / 2)
    const beat: Beat = {
      start,
      end: end === lastFrameTime ? duration : end,
      camera: cameraBeat(a, b, lead, orbit, beats.at(-1)?.camera.follow),
      actors: subjects.map(subject => {
        const midEntity = middle.entities.find(e => e.entityId === subject.id)!
        return actorBeat(
          a.entities.find(e => e.entityId === subject.id)!,
          b.entities.find(e => e.entityId === subject.id)!,
          midEntity.gait,
          midEntity.visible !== false,
          start < end ? motionAt(tracks.get(subject.id) ?? [], middle.time) : undefined,
          activeActorNotes(scene, shot, subject, middle.time).acting
        )
      })
    }
    const current = beats.at(-1)
    if (previous && current && compatible(previous, beat)) {
      current.end = beat.end
      current.camera.orbit += beat.camera.orbit
    } else {
      beats.push({ ...beat, camera: { ...beat.camera } })
    }
    previous = beat
    a = b
  }
  const merged = mergeShortBeats(beats, new Set([...authored, duration]), Boolean(shot.camera.movePresetId))
  const leadIndex = lead ? subjects.findIndex(s => s.id === lead.id) : -1
  for (let i = 1; i < merged.length; i++) {
    const prev = merged[i - 1]!, cur = merged[i]!
    const leadActor = leadIndex >= 0 ? cur.actors[leadIndex] : undefined
    if (prev.camera.follow && cur.camera.travel && !cur.camera.follow && !cur.camera.orbit && !leadActor?.travel) {
      cur.camera.settle = true
    }
  }
  return merged
}

const TRAVEL_VERBS: Partial<Record<EntityState['gait'], string>> = {
  walk: 'walks', jog: 'jogs', run: 'runs', crouch: 'crouch-walks'
}

export function actorActions(
  beats: Beat[],
  names: string[],
  subjects?: readonly Entity[],
  explicitStillness = false
): string[][] {
  const previousTravel = new Map<number, V3>()
  return beats.map((beat, index) => beat.actors.map((actor, i) => {
    const name = names[i]!
    const previous = beats[index - 1]?.actors[i]
    const subject = subjects?.[i]
    const hasActiveClip = Boolean(subject?.sourceFile && (subject.animationSpeed ?? 1) > 0)
    const suffix = actor.acting ? ` (${actor.acting})` : ''
    if (!actor.visible) {
      return previous?.visible !== false && previous !== undefined
        ? `${name} vanishes from the frame`
        : `${name} remains out of frame`
    }
    const prefix = previous && !previous.visible ? `${name} appears` : name
    const appearedOnly = Boolean(previous && !previous.visible)
    if (actor.motion) return `${appearedOnly ? `${name} appears and` : name} performs ${actor.motion}${suffix}`
    if (actor.travel) {
      const prior = previousTravel.get(i)
      previousTravel.set(i, actor.travel)
      if (hasActiveClip && subject?.animationClip) {
        const clipLabel = humanizeClipName(subject.animationClip)
        return (prior && direction(prior, actor.travel) < -0.5
          ? `${name} reverses direction while performing ${clipLabel}`
          : `${appearedOnly ? `${name} appears and` : name} moves (${clipLabel})`) + suffix
      }
      const verb = TRAVEL_VERBS[actor.gait ?? 'stand'] ?? 'moves'
      return (prior && direction(prior, actor.travel) < -0.5
        ? `${name} reverses direction and ${verb}`
        : `${appearedOnly ? `${name} appears and` : name} ${verb}`) + suffix
    }
    if (appearedOnly) return `${prefix} in the frame${suffix}`
    if (actor.turn) return `${name} turns in place${actor.pose ? ' and changes pose' : ''}${suffix}`
    if (actor.pose) return `${name} changes pose${suffix}`
    if (hasActiveClip) return `${name} performs ${humanizeClipName(subject?.animationClip)}${suffix}`
    if (previous?.travel || previous?.turn || previous?.motion || previous?.pose) return `${name} pauses${suffix}`
    const isPerson = subject ? assetSpec(subject.assetId).category === 'people' : false
    if (isPerson && (actor.idleGait ?? 'stand') === 'stand' && !explicitStillness) {
      return `${name} stands with natural breathing and subtle weight shift${suffix}`
    }
    return `${name} holds${suffix}`
  }))
}
