import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { ShotEvaluator } from '../../src/engine/evaluate'
import { shotFrameTiming } from '../../src/engine/frame-timing'
import { effectiveModelAnimationOffset, modelRootMotionUsesBlocking } from '../../src/engine/model-animation'
import { createActorMark, createEntity, createProject, parseProject, serializeProject, validateProject } from '../../src/engine/schema'
import { createContinuationShot } from '../../src/engine/shot-continuation'
import type { Entity, Scene, Shot } from '../../src/engine/types'
import { ModelAnimation } from '../../src/renderer/viewport/ModelAnimation'

function rig() {
  const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
  const bone = new THREE.Bone()
  bone.name = 'Root'
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  model.add(mesh)
  stage.add(model)
  root.add(stage)
  const clips = [0, 5].map((start, i) => new THREE.AnimationClip(i ? 'WalkB' : 'Walk', 4, [
    new THREE.VectorKeyframeTrack('Root.position', [0, 4], [start, 0, 0, start + 4, 0, 2])
  ]))
  return { root, stage, bone, animation: new ModelAnimation(stage, model, clips) }
}

function worldPosition(view: ReturnType<typeof rig>, scene: Scene, shot: Shot, entity: Entity, time: number) {
  const pose = new ShotEvaluator(scene, shot).evaluate(time).entities.find(e => e.entityId === entity.id)!
  const track = scene.blocking.find(t => t.id === shot.blockingTakeId)?.tracks.find(t => t.entityId === entity.id)
  const blocking = modelRootMotionUsesBlocking(track)
  view.root.position.set(pose.position.x, pose.position.y, pose.position.z)
  view.root.rotation.y = pose.heading
  view.root.scale.setScalar(entity.transform.scale)
  view.animation.seek(entity, time, blocking, effectiveModelAnimationOffset(entity, shot))
  return view.bone.getWorldPosition(new THREE.Vector3()).toArray()
}

describe('skeletal root motion regressions', () => {
  it('keeps legacy blocking defaults and validates the optional travel policy', () => {
    const doc = createProject('Legacy')
    const track = { entityId: 'actor', marks: [createActorMark({ x: 0, y: 0, z: 0 }, 0, 'stand')] }
    doc.scenes[0]!.blocking[0]!.tracks.push(track)
    expect(modelRootMotionUsesBlocking(track)).toBe(true)
    expect(modelRootMotionUsesBlocking(undefined)).toBe(false)
    expect(validateProject(doc)).toEqual([])
    Object.assign(track, { modelRootMotion: 'invalid' })
    expect(validateProject(doc).some(issue => issue.path.endsWith('.modelRootMotion'))).toBe(true)
  })

  it.each([false, true])('preserves the cut and later seeks across T2/T3, blocking=%s', (marked) => {
    const doc = createProject('Root continuity'), scene = doc.scenes[0]!, source = scene.shots[0]!
    source.duration = 2
    source.fps = 30
    const entity = createEntity('custom.audit', 'Audit', { x: 3, y: 0, z: -2 })
    Object.assign(entity, { sourceFile: 'assets/audit.glb', animationOffset: 0.35, animationSpeed: 1.2 })
    entity.transform.scale = 2
    entity.transform.rotationY = 0.7
    scene.entities.push(entity)
    if (marked) scene.blocking[0]!.tracks.push({ entityId: entity.id, marks: [
      { ...createActorMark({ x: 3, y: 0, z: -2 }, 0, 'stand'), arriveHeading: 0.7 }
    ] })
    const end = shotFrameTiming(source).lastFrameTime
    const expected = worldPosition(rig(), scene, source, entity, end)
    const next = createContinuationShot(scene, source, 'T2')
    scene.shots.push(next)
    const reopened = parseProject(serializeProject(doc)).doc!.scenes[0]!
    const view = rig()
    for (const t of [0, 0.2, 0]) {
      const actual = worldPosition(view, reopened, reopened.shots[1]!, entity, t)
      const reference = t === 0 ? expected : worldPosition(rig(), scene, source, entity, end + t)
      actual.forEach((value, i) => expect(value).toBeCloseTo(reference[i]!, 8))
    }
    const third = createContinuationShot(reopened, reopened.shots[1]!, 'T3')
    const secondEnd = worldPosition(rig(), reopened, reopened.shots[1]!, entity, shotFrameTiming(next).lastFrameTime)
    worldPosition(view, reopened, third, entity, 0).forEach((value, i) => expect(value).toBeCloseTo(secondEnd[i]!, 8))
  })

  it('returns to the exact t=0 pose with a nonzero offset regardless of seek order', () => {
    const entity = createEntity('custom.audit', 'Audit', { x: 0, y: 0, z: 0 })
    entity.animationOffset = 0.8
    const direct = rig(), reused = rig()
    direct.animation.seek(entity, 0, true)
    reused.animation.seek(entity, 1.3, true)
    reused.animation.seek(entity, 0, true)
    expect(reused.bone.getWorldPosition(new THREE.Vector3()).toArray()).toEqual(direct.bone.getWorldPosition(new THREE.Vector3()).toArray())
  })

  it('measuring a different clip preserves the visible pose and subsequent seek results', () => {
    const entity = createEntity('custom.audit', 'Audit', { x: 0, y: 0, z: 0 })
    const other = { ...entity, animationClip: 'WalkB' }
    const queried = rig(), direct = rig()
    queried.animation.seek(entity, 0.8, true)
    const before = queried.bone.getWorldPosition(new THREE.Vector3()).toArray()
    expect(queried.animation.rootMotion(other)?.rootSpeed).toBeGreaterThan(1)
    expect(queried.bone.getWorldPosition(new THREE.Vector3()).toArray()).toEqual(before)
    for (const t of [0, 1, 0]) {
      queried.animation.seek(other, t, true)
      direct.animation.seek(other, t, true)
      expect(queried.bone.getWorldPosition(new THREE.Vector3()).toArray()).toEqual(direct.bone.getWorldPosition(new THREE.Vector3()).toArray())
    }
  })
})
