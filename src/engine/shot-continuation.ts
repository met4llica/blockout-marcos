import { ShotEvaluator } from './evaluate'
import { shotFrameTiming } from './frame-timing'
import { newId } from './ids'
import { createActorMark, createCameraMark, createShot } from './schema'
import { GAITS } from './gaits'
import type { GaitId, Scene, Shot } from './types'

/** Snapshot the source at the same sample used by the last exported frame. */
export function createContinuationShot(scene: Scene, source: Shot, name: string): Shot {
  const { time, camera, entities } = new ShotEvaluator(scene, source).evaluate(shotFrameTiming(source).lastFrameTime)
  const sourceTake = scene.blocking.find((take) => take.id === source.blockingTakeId) ?? scene.blocking[0]
  const tracked = new Set(sourceTake?.tracks.filter((track) => track.marks.length > 0).map((track) => track.entityId))
  const stageEntities = new Map(scene.entities.map((entity) => [entity.id, entity]))
  const take = {
    id: newId('take'),
    name,
    tracks: entities.map((entity) => {
      const stagePose = stageEntities.get(entity.entityId)?.params?.pose
      const gait = !tracked.has(entity.entityId) && typeof stagePose === 'string' && Object.hasOwn(GAITS, stagePose)
        ? stagePose as GaitId
        : entity.gait
      const mark = createActorMark({ ...entity.position }, 0, gait)
      mark.arriveHeading = entity.heading
      if (entity.joints) mark.joints = { ...entity.joints }
      mark.poseSample = {
        time: entity.animationTime ?? time,
        distanceTravelled: entity.distanceTravelled,
        speed: entity.speed
      }
      return { entityId: entity.entityId, marks: [mark] }
    })
  }
  const shot = createShot(scene, name)
  scene.blocking.push(take)
  shot.blockingTakeId = take.id
  shot.fps = source.fps
  shot.aspect = source.aspect
  shot.environment = { ...(source.environment ?? scene.environment) }
  if (source.continuityIds) shot.continuityIds = [...source.continuityIds]

  const mark = createCameraMark({ ...camera.position }, 0, camera.pan, camera.tilt, camera.focalLength)
  mark.roll = camera.roll
  mark.focusDistance = camera.focusDistance
  shot.camera.sensorId = source.camera.sensorId
  shot.camera.marks = [mark]
  return shot
}
