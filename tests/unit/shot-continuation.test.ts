import { describe, expect, it } from 'vitest'
import { ShotEvaluator } from '../../src/engine/evaluate'
import { createActorMark, createCameraMark, createEntity, createProject, parseProject, serializeProject } from '../../src/engine/schema'
import { createContinuationShot } from '../../src/engine/shot-continuation'
import { continuityPromptLines } from '../../src/engine/reel'

describe('createContinuationShot', () => {
  it.each([false, true])('drops source frame edges while retaining other references, explicit selection=%s', (explicit) => {
    const doc = createProject('Frame edges'), scene = doc.scenes[0]!, source = scene.shots[0]!
    scene.continuity = [
      { id: 'start', role: 'firstFrame', images: ['refs/T1-start.png'], notes: '' },
      { id: 'end', role: 'lastFrame', images: ['refs/T1-end.png'], notes: '' },
      { id: 'face', role: 'identity', images: ['refs/face.png'], notes: '' },
      { id: 'suit', role: 'wardrobe', images: ['refs/suit.png'], notes: '' },
      { id: 'place', role: 'location', images: ['refs/place.png'], notes: '' }
    ]
    if (explicit) source.continuityIds = ['start', 'face', 'end', 'suit']
    const original = structuredClone(source)
    const next = createContinuationShot(scene, source, 'T2')
    scene.shots.push(next)
    expect(next.continuityIds).toEqual(explicit ? ['face', 'suit'] : undefined)
    expect(continuityPromptLines(scene, next).join('\n')).not.toMatch(/T1-start|T1-end/)
    expect(source).toEqual(original)
    const reopened = parseProject(serializeProject(doc)).doc!.scenes[0]!
    expect(reopened.shots[1]!.continuityIds).toEqual(next.continuityIds)
    expect(createContinuationShot(reopened, reopened.shots[1]!, 'T3').continuityIds).toEqual(next.continuityIds)
    expect(scene.continuity).toHaveLength(5)
  })

  it('keeps residential streets on the stage without creating blocking tracks for them', () => {
    const scene = createProject('Street').scenes[0]!
    const street = createEntity('env.residentialStreet', 'Street', { x: 0, y: 0, z: 0 })
    scene.entities.push(street)
    const shot = createContinuationShot(scene, scene.shots[0]!, 'Next')
    const take = scene.blocking.find(item => item.id === shot.blockingTakeId)!
    expect(take.tracks).toEqual([])
    expect(new ShotEvaluator(scene, shot).evaluate(0).entities[0]?.position).toEqual(street.transform.position)
  })

  it('keeps the exact rendered end pose, lens and light in isolated, serializable blocking', () => {
    const project = createProject('Continuity')
    const scene = project.scenes[0]!
    const source = scene.shots[0]!
    source.duration = 4.6
    source.camera.sensorId = 'fullFrame'
    source.camera.rig = 'handheld'
    source.environment = { lighting: 'interiorWarm', sunAzimuth: 0.7, sunElevation: 0.3, fog: 0.1 }
    source.continuityIds = ['location']
    source.camera.marks = [
      createCameraMark({ x: 0, y: 1.5, z: 3 }, 0, 0, 0.1, 28),
      { ...createCameraMark({ x: 2, y: 1.8, z: 2 }, 4.6, -0.2, 0.3, 40), roll: 0.1, focusDistance: 4 }
    ]
    const actor = createEntity('person.man', 'Lead', { x: 0, y: 0, z: 0 })
    const prop = createEntity('prop.bottle', 'Bottle', { x: 1, y: 0.3, z: 0 })
    const seated = createEntity('person.man', 'Passenger', { x: 0, y: 0, z: 0 })
    seated.params = { pose: 'sit' }
    seated.attachedTo = prop.id
    seated.attachedLocal = { x: 0, y: 0.6, z: -0.5, rotY: 0.4 }
    scene.entities.push(actor, prop, seated)
    scene.blocking[0]!.tracks = [
      { entityId: actor.id, marks: [
        { ...createActorMark({ x: 0, y: 0, z: 0 }, 0, 'walk'), joints: { headY: 0.1 } },
        { ...createActorMark({ x: 1, y: 0, z: -2 }, 4.6, 'jog'), joints: { headY: -0.8, shoulderRX: 0.5 } }
      ] },
      { entityId: prop.id, marks: [
        createActorMark({ x: 1, y: 0.3, z: 0 }, 0, 'stand'),
        createActorMark({ x: 1, y: 0.6, z: -1 }, 4.6, 'stand')
      ] }
    ]
    const lastFrameTime = 109 / 24
    const expected = new ShotEvaluator(scene, source).evaluate(lastFrameTime)
    const continuation = createContinuationShot(scene, source, 'Next')
    scene.shots.push(continuation)
    expect(continuation.blockingTakeId).not.toBe(source.blockingTakeId)
    expect(continuation.environment).toEqual(source.environment)
    expect(continuation.environment).not.toBe(source.environment)
    expect(continuation.continuityIds).toEqual(source.continuityIds)

    const reopened = parseProject(serializeProject(project)).doc!.scenes[0]!
    const start = new ShotEvaluator(reopened, reopened.shots[1]!).evaluate(0)
    expect(start.camera).toEqual(expected.camera)
    for (const entity of expected.entities) {
      const { heading, ...pose } = entity
      const initial = start.entities.find((e) => e.entityId === entity.entityId)!
      expect(initial.heading).toBeCloseTo(heading)
      expect(initial).toMatchObject({
        ...pose, gait: entity.entityId === seated.id ? 'sit' : entity.gait, animationTime: lastFrameTime
      })
    }
    expect(start.entities[0]!.position.x).toBeLessThan(1)

    const nextTake = scene.blocking.find((take) => take.id === continuation.blockingTakeId)!
    nextTake.tracks[0]!.marks[0]!.position.x = 5
    nextTake.tracks[0]!.marks[0]!.joints!.headY = 0
    continuation.environment!.fog = 0.6
    expect(new ShotEvaluator(scene, source).evaluate(lastFrameTime)).toEqual(expected)
    expect(source.environment.fog).toBe(0.1)
  })
})

  it('fades rig noise from zero over 0.35s on continuation shots so t=0 matches the cut while steadicam/handheld works', () => {
    const project = createProject('RigCut')
    const scene = project.scenes[0]!
    const source = scene.shots[0]!
    source.camera.rig = 'handheld'
    source.camera.rigIntensity = 0.8
    source.camera.marks = [createCameraMark({ x: 0, y: 1.6, z: 3 }, 0, 0, 0, 35)]
    const lastFrameTime = 119 / 24
    const expectedEnd = new ShotEvaluator(scene, source).evaluate(lastFrameTime).camera

    const next = createContinuationShot(scene, source, 'T2')
    next.camera.rig = 'steadicam'
    next.camera.rigIntensity = 0.7
    scene.shots.push(next)

    const ev = new ShotEvaluator(scene, next)
    // At t=0 on a continuation, rig offset is strictly zero so the cut matches expectedEnd.
    expect(ev.evaluate(0).camera).toEqual(expectedEnd)
    // By t=0.5s, steadicam drift is active (non-zero difference from the static mark).
    const later = ev.evaluate(0.5).camera
    const moved = Math.hypot(
      later.position.x - expectedEnd.position.x,
      later.position.y - expectedEnd.position.y,
      later.position.z - expectedEnd.position.z
    ) + Math.abs(later.pan - expectedEnd.pan)
    expect(moved).toBeGreaterThan(0)
  })
