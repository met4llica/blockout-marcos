import { ShotEvaluator } from './evaluate'
import { assetSpec } from './assets'
import type { CameraMarkSpec, CameraMoveContext } from './camera-moves'
import { shotFrameTiming } from './frame-timing'
import { newId } from './ids'
import { effectiveModelAnimationOffset, modelRootMotionUsesBlocking } from './model-animation'
import { createActorMark, createCameraMark, createShot } from './schema'
import { GAITS } from './gaits'
import type { CameraState, EntityTrack, GaitId, Scene, Shot } from './types'

/** Ease a preset into the inherited view without crossing through the performer. */
export function continuationCameraSpecs(
  specs: CameraMarkSpec[], start: CameraState, subjectAt: CameraMoveContext['subjectAt'], aimHeight: number
): (CameraMarkSpec & Pick<CameraState, 'focusDistance'>)[] {
  if (!specs[0] || specs[0].time !== 0 || specs.length < 2) {
    throw new Error('This preset cannot start from the inherited camera pose.')
  }
  const first = specs[0]
  const anchor = {
    ...first, position: { ...start.position }, pan: start.pan, tilt: start.tilt,
    roll: start.roll, focalLength: start.focalLength, focusDistance: start.focusDistance
  }
  const rollOffset = start.roll - first.roll
  const path = specs.slice(1).map(mark => ({ ...mark, roll: mark.roll + rollOffset, focusDistance: start.focusDistance }))
  const firstDifference = Math.hypot(
    start.position.x - first.position.x, start.position.y - first.position.y, start.position.z - first.position.z
  )
  if (firstDifference < 0.001) return [anchor, ...path]

  const bridgeEnd = Math.min(0.8, specs.at(-1)!.time / 2)
  const endIndex = path.findIndex(mark => mark.time >= bridgeEnd)
  const end = path[endIndex]!
  const fromSubject = subjectAt(0), toSubject = subjectAt(end.time)
  const offset = (position: CameraMarkSpec['position'], subject: typeof fromSubject) => {
    const x = position.x - subject.x, z = position.z - subject.z
    return { azimuth: Math.atan2(x, z), radius: Math.hypot(x, z), y: position.y - subject.y }
  }
  const from = offset(start.position, fromSubject), to = offset(end.position, toSubject)
  const delta = (a: number, b: number): number => Math.atan2(Math.sin(b - a), Math.cos(b - a))
  const blend = (a: number, b: number, u: number): number => a + (b - a) * u
  const aimTilt = (radius: number, y: number): number => Math.atan2(aimHeight - y, radius)
  const bridge = [0.25, 0.5, 0.75].map(u => {
    const time = end.time * u
    const subject = subjectAt(time)
    const azimuth = from.azimuth + delta(from.azimuth, to.azimuth) * u
    const radius = blend(from.radius, to.radius, u)
    const y = blend(from.y, to.y, u)
    const panOffset = blend(delta(from.azimuth, start.pan), delta(to.azimuth, end.pan), u)
    const tiltOffset = blend(start.tilt - aimTilt(from.radius, from.y), end.tilt - aimTilt(to.radius, to.y), u)
    return {
      ...end, time,
      position: { x: subject.x + Math.sin(azimuth) * radius, y: subject.y + y, z: subject.z + Math.cos(azimuth) * radius },
      pan: azimuth + panOffset, tilt: aimTilt(radius, y) + tiltOffset,
      roll: start.roll + delta(start.roll, end.roll) * u, focalLength: blend(start.focalLength, end.focalLength, u),
      hold: 0, easeIn: 0, easeOut: 0
    }
  })
  return [anchor, ...bridge, ...path.slice(endIndex)]
}

/** Snapshot the source at the same sample used by the last exported frame. */
export function createContinuationShot(scene: Scene, source: Shot, name: string): Shot {
  const { time, camera, entities } = new ShotEvaluator(scene, source).evaluate(shotFrameTiming(source).lastFrameTime)
  const sourceTake = scene.blocking.find((take) => take.id === source.blockingTakeId) ?? scene.blocking[0]
  const tracked = new Set(sourceTake?.tracks.filter((track) => track.marks.length > 0).map((track) => track.entityId))
  const stageEntities = new Map(scene.entities.map((entity) => [entity.id, entity]))
  const take = {
    id: newId('take'),
    name,
    tracks: entities.filter(entity => {
      const stageEntity = stageEntities.get(entity.entityId)!
      // An animated environment still needs its evaluated pose.
      return assetSpec(stageEntity.assetId).category !== 'environment' || tracked.has(entity.entityId)
    }).map((entity): EntityTrack => {
      const stagePose = stageEntities.get(entity.entityId)?.params?.pose
      const gait = !tracked.has(entity.entityId) && typeof stagePose === 'string' && Object.hasOwn(GAITS, stagePose)
        ? stagePose as GaitId
        : entity.gait
      const mark = createActorMark({ ...entity.position }, 0, gait)
      mark.arriveHeading = entity.heading
      if (entity.joints) mark.joints = { ...entity.joints }
      if (entity.visible === false) mark.visible = false
      mark.poseSample = {
        time: entity.animationTime ?? time,
        distanceTravelled: entity.distanceTravelled,
        speed: entity.speed
      }
      const track: EntityTrack = { entityId: entity.entityId, marks: [mark] }
      if (stageEntities.get(entity.entityId)?.sourceFile) {
        const sourceTrack = sourceTake?.tracks.find(item => item.entityId === entity.entityId)
        track.modelRootMotion = modelRootMotionUsesBlocking(sourceTrack) ? 'blocking' : 'clip'
      }
      return track
    })
  }
  const shot = createShot(scene, name)
  shot.continuationOf = source.id
  scene.blocking.push(take)
  shot.blockingTakeId = take.id
  shot.fps = source.fps
  shot.aspect = source.aspect
  shot.environment = { ...(source.environment ?? scene.environment) }
  if (source.continuityIds) {
    const frameEdges = new Set((scene.continuity ?? [])
      .filter(card => card.role === 'firstFrame' || card.role === 'lastFrame').map(card => card.id))
    shot.continuityIds = source.continuityIds.filter(id => !frameEdges.has(id))
  }
  const modelOffsets: Record<string, number> = {}
  for (const entity of scene.entities) {
    if (!entity.sourceFile) continue
    const baseOffset = effectiveModelAnimationOffset(entity, source)
    const speed = entity.animationSpeed ?? 1
    modelOffsets[entity.id] = baseOffset + time * speed
  }
  if (Object.keys(modelOffsets).length > 0) shot.modelAnimationOffsets = modelOffsets

  const mark = createCameraMark({ ...camera.position }, 0, camera.pan, camera.tilt, camera.focalLength)
  mark.roll = camera.roll
  mark.focusDistance = camera.focusDistance
  shot.camera.sensorId = source.camera.sensorId
  shot.camera.marks = [mark]
  return shot
}
