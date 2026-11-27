import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ShotEvaluator } from '../../src/engine/evaluate'
import { animationFootContact, footContact, footReleaseWeight, solveTwoBoneIK } from '../../src/engine/foot-lock'
import { getProfile } from '../../src/engine/profiles'
import { createActorMark, createEntity, createProject, parseProject, serializeProject, validateProject } from '../../src/engine/schema'
import { prepareShotExports } from '../../src/renderer/export/preflight'
import { registerSceneManager } from '../../src/renderer/export/scene-access'
import { ModelAnimation } from '../../src/renderer/viewport/ModelAnimation'
import { SceneManager } from '../../src/renderer/viewport/SceneManager'

function rig(speed = 0.05) {
  const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
  const hip = new THREE.Bone(), knee = new THREE.Bone(), foot = new THREE.Bone()
  hip.name = 'LeftUpLeg'; knee.name = 'LeftLeg'; foot.name = 'LeftFoot'
  hip.position.set(0, 1.6, 0); knee.position.set(0, -0.8, 0.3); foot.position.set(0, -0.8, -0.3)
  hip.add(knee); knee.add(foot)
  const rightHip = new THREE.Bone(), rightKnee = new THREE.Bone(), rightFoot = new THREE.Bone()
  rightHip.name = 'RightUpLeg'; rightKnee.name = 'RightLeg'; rightFoot.name = 'RightFoot'
  rightHip.position.set(0.3, 1.6, 0); rightKnee.position.set(0, -0.8, 0.3); rightFoot.position.set(0, -0.8, -0.3)
  rightHip.add(rightKnee); rightKnee.add(rightFoot)
  model.add(hip, rightHip); stage.add(model); root.add(stage)
  const clip = new THREE.AnimationClip('Slip', 2, [new THREE.VectorKeyframeTrack('LeftUpLeg.position', [0, 2], [0, 1.6, 0, 0.1, 1.6, 0])])
  const animation = new ModelAnimation(stage, model, [clip], time => { root.position.x = time * speed })
  return { root, hip, knee, foot, rightHip, rightKnee, rightFoot, animation }
}

function bipedRig(
  tracks: THREE.KeyframeTrack[],
  duration = 2,
  worldAt?: (time: number, root: THREE.Group) => void | { attached?: boolean; groundY?: number },
  warn?: () => void
) {
  const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hips'; hips.position.set(0, 1.0, 0)
  const makeLeg = (side: 'Left' | 'Right', x: number) => {
    const hip = new THREE.Bone(), knee = new THREE.Bone(), foot = new THREE.Bone()
    hip.name = `${side}UpLeg`; knee.name = `${side}Leg`; foot.name = `${side}Foot`
    hip.position.set(x, 0, 0)
    knee.position.set(0, -0.5, -0.05)
    foot.position.set(0, -0.5, 0.05)
    hip.add(knee); knee.add(foot); hips.add(hip)
    return { hip, knee, foot }
  }
  const left = makeLeg('Left', -0.15)
  const right = makeLeg('Right', 0.15)
  model.add(hips); stage.add(model); root.add(stage)
  const clip = new THREE.AnimationClip('Biped', duration, tracks)
  const animation = new ModelAnimation(stage, model, [clip], worldAt ? time => worldAt(time, root) : undefined, warn)
  return { root, stage, model, hips, left, right, animation }
}
const entity = () => Object.assign(createEntity('custom.test', 'Test', { x: 0, y: 0, z: 0 }), { footLock: true })

describe('foot lock', () => {
  it('uses relative animation height with hysteresis and a continuous three-frame release', () => {
    expect(animationFootContact(0.03, 0, false)).toBe(false)
    expect(animationFootContact(0.03, 0, true)).toBe(true)
    expect(animationFootContact(0.05, 0, true)).toBe(false)
    expect(animationFootContact(10.01, 10, false)).toBe(true)
    expect(footReleaseWeight(0)).toBe(1)
    expect(footReleaseWeight(0.05)).toBeCloseTo(0.5)
    expect(footReleaseWeight(0.1)).toBe(0)
    expect(footReleaseWeight(1)).toBe(0)
  })
  it('pins a low animated foot even when blocking speed exceeds the old world-speed threshold', () => {
    const view = rig(1.2), e = entity()
    view.animation.seek(e, 0, false)
    const anchor = view.foot.getWorldPosition(new THREE.Vector3())
    for (const time of [0.1, 0.03, 0.1]) {
      view.animation.seek(e, time, false)
      expect(view.foot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)).toBeLessThan(1e-10)
    }
    e.footLock = false
    view.animation.seek(e, 0.1, false)
    expect(view.foot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)).toBeGreaterThan(0.1)
    view.animation.dispose()
  })
  it('detects slow grounded synthetic curves, releases fast or lifted feet', () => {
    const p = { x: 0, y: 0.03, z: 0 }
    expect(footContact(p, { ...p, x: 0.001 }, 1 / 60)).toBe(true)
    expect(footContact(p, { ...p, x: 0.02 }, 1 / 60)).toBe(false)
    expect(footContact({ ...p, y: 0.3 }, { ...p, y: 0.3 }, 1 / 60)).toBe(false)
    expect(footContact(p, p, 0)).toBe(false)
  })
  it('solves reachable targets and preserves both segment lengths on synthetic curves', () => {
    const hip = { x: 0, y: 1.6, z: 0 }, knee = { x: 0, y: 0.8, z: 0.3 }, foot = { x: 0, y: 0, z: 0 }
    for (const x of [-0.2, 0, 0.2]) {
      const solved = solveTwoBoneIK(hip, knee, foot, { x, y: 0, z: 0 })
      expect(solved.foot.x).toBeCloseTo(x, 10)
      const distance = (a: typeof hip, b: typeof hip) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
      expect(distance(hip, solved.knee)).toBeCloseTo(distance(hip, knee), 10)
      expect(distance(solved.knee, solved.foot)).toBeCloseTo(distance(knee, foot), 10)
    }
    const clamped = solveTwoBoneIK(hip, knee, foot, { x: 100, y: 0, z: 0 })
    expect(Math.hypot(clamped.foot.x, clamped.foot.y - hip.y, clamped.foot.z)).toBeLessThan(1.71)
  })
  it('pins a sliding foot in world space and restores raw animation when disabled', () => {
    const view = rig(), e = entity()
    view.animation.seek(e, 0, false)
    const anchor = view.foot.getWorldPosition(new THREE.Vector3())
    view.animation.seek(e, 0.8, false)
    expect(view.foot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)).toBeLessThan(1e-10)
    e.footLock = false
    view.animation.seek(e, 0.8, false)
    expect(view.foot.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(0.08)
  })
  it('produces identical bone matrices on unordered seeks, loops and repeated frames', () => {
    const reused = rig(), e = entity()
    for (const time of [0.8, 0, 1.3, 0.8, 2.2, 0.8, 0]) {
      const fresh = rig()
      fresh.animation.seek(e, time, false)
      reused.animation.seek(e, time, false)
      for (const key of ['hip', 'knee', 'foot'] as const) {
        fresh[key].updateWorldMatrix(true, false); reused[key].updateWorldMatrix(true, false)
        expect(reused[key].matrixWorld.elements).toEqual(fresh[key].matrixWorld.elements)
      }
      fresh.animation.dispose()
    }
    reused.animation.dispose()
  })
  it('warns once and leaves rigs without feet unchanged', () => {
    const warn = vi.fn(), stage = new THREE.Group(), model = new THREE.Group()
    stage.add(model)
    const anim = new ModelAnimation(stage, model, [], undefined, warn)
    anim.seek(entity(), 0, false); anim.seek(entity(), 1, false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(stage.position.toArray()).toEqual([0, 0, 0])
  })
  it('round-trips optional footLock and rejects non-booleans', () => {
    const doc = createProject('Feet'), e = entity()
    doc.scenes[0]!.entities.push(e)
    expect(parseProject(serializeProject(doc)).doc!.scenes[0]!.entities[0]!.footLock).toBe(true)
    Object.assign(e, { footLock: 'true' })
    expect(validateProject(doc).some(issue => issue.path.endsWith('.footLock'))).toBe(true)
  })

  it('disables foot-lock and warns once when only one leg is detected', () => {
    const warn = vi.fn()
    const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
    const hip = new THREE.Bone(), knee = new THREE.Bone(), foot = new THREE.Bone()
    hip.name = 'LeftUpLeg'; knee.name = 'LeftLeg'; foot.name = 'LeftFoot'
    hip.position.set(0, 1.0, 0); knee.position.set(0, -0.5, -0.05); foot.position.set(0, -0.5, 0.05)
    hip.add(knee); knee.add(foot); model.add(hip); stage.add(model); root.add(stage)
    const clip = new THREE.AnimationClip('OneLeg', 2, [new THREE.VectorKeyframeTrack('LeftUpLeg.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])])
    const anim = new ModelAnimation(stage, model, [clip], time => { root.position.x = time * 1.0 }, warn)
    expect(anim.footLockAvailable).toBe(false)
    const e = entity()
    anim.seek(e, 0, false)
    const startX = foot.getWorldPosition(new THREE.Vector3()).x
    anim.seek(e, 0.5, false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(foot.getWorldPosition(new THREE.Vector3()).x - startX).toBeCloseTo(0.5, 5)
    anim.dispose()
  })

  it('does not pin either foot during jump flight phase or in an airborne-only clip', () => {
    // Jump: grounded at t=0, airborne at t=0.5 (both feet ~0.55m above floor), lands at t=1.0
    const jumpTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 0.15, 0.5, 0.85, 1.0], [
        0, 1.0, 0,
        0, 1.0, 0,
        0, 1.55, 0,
        0, 1.0, 0,
        0, 1.0, 0
      ]),
      new THREE.VectorKeyframeTrack('RightUpLeg.position', [0, 0.5, 1.0], [
        0.15, 0, 0,
        0.15, 0.1, 0,
        0.15, 0, 0
      ])
    ]
    const locked = bipedRig(jumpTracks, 1.0, (time, r) => { r.position.z = -time * 1.5 })
    const raw = bipedRig(jumpTracks, 1.0, (time, r) => { r.position.z = -time * 1.5 })
    const eLocked = entity()
    const eRaw = { ...entity(), footLock: false }
    locked.animation.seek(eLocked, 0.5, false)
    raw.root.position.z = -0.5 * 1.5
    raw.animation.seek(eRaw, 0.5, false)
    expect(locked.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(raw.left.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    expect(locked.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(raw.right.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    locked.animation.dispose(); raw.animation.dispose()

    // Pure airborne clip: both feet hover 0.45m..0.55m above origin the entire clip
    const airTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 0.5, 1.0], [0, 1.45, 0, 0, 1.55, 0, 0, 1.45, 0])
    ]
    const airLocked = bipedRig(airTracks, 1.0, (time, r) => { r.position.x = time * 1.2 })
    const airRaw = bipedRig(airTracks, 1.0, (time, r) => { r.position.x = time * 1.2 })
    airLocked.animation.seek(eLocked, 0.5, false)
    airRaw.root.position.x = 0.5 * 1.2
    airRaw.animation.seek(eRaw, 0.5, false)
    expect(airLocked.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(airRaw.left.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    expect(airLocked.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(airRaw.right.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    airLocked.animation.dispose(); airRaw.animation.dispose()
  })

  it('releases both feet when actor marks lift 15 cm on a flat clip, while flat walking still pins', () => {
    const flatClip = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 1.0, 0, 0, 1.0, 0])
    ]

    // 1. Jump via blocking marks: root lifts 0 -> 0.15 m -> 0 on a flat clip.
    const doc = createProject('MarkJump')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    shot.duration = 2
    const jumper = Object.assign(createEntity('custom.jumper', 'Jumper', { x: 0, y: 0, z: 0 }), { footLock: true })
    scene.entities.push(jumper)
    scene.blocking[0]!.tracks.push({
      entityId: jumper.id,
      marks: [
        createActorMark({ x: 0, y: 0, z: 0 }, 0, 'walk'),
        createActorMark({ x: 0, y: 0.15, z: -0.6 }, 0.5, 'walk'),
        createActorMark({ x: 0, y: 0, z: -1.2 }, 1.0, 'walk')
      ]
    })
    const evaluator = new ShotEvaluator(scene, shot)
    const syncJump = (time: number, r: THREE.Group) => {
      const pose = evaluator.evaluate(time).entities.find(es => es.entityId === jumper.id)!
      r.position.set(pose.position.x, pose.position.y, pose.position.z)
      r.rotation.y = pose.heading
    }
    const lockedJump = bipedRig(flatClip, 1.0, syncJump)
    const rawJump = bipedRig(flatClip, 1.0, syncJump)
    const rawJumper = { ...jumper, footLock: false }
    for (const sampleT of [0.4, 0.5]) {
      lockedJump.animation.seek(jumper, sampleT, true)
      syncJump(sampleT, rawJump.root)
      rawJump.animation.seek(rawJumper, sampleT, true)
      expect(
        lockedJump.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(
          rawJump.left.foot.getWorldPosition(new THREE.Vector3())
        )
      ).toBeLessThan(1e-5)
      expect(
        lockedJump.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(
          rawJump.right.foot.getWorldPosition(new THREE.Vector3())
        )
      ).toBeLessThan(1e-5)
    }
    expect(lockedJump.left.foot.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(0.15, 4)
    expect(lockedJump.right.foot.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(0.15, 4)
    lockedJump.animation.dispose(); rawJump.animation.dispose()

    // 2. Flat walking at y=0 still pins grounded feet (within leg reach: 0.09 m travel).
    const flatWalk = bipedRig(flatClip, 1.0, (time, r) => {
      r.position.set(0, 0, -time * 0.6)
    })
    const walker = entity()
    flatWalk.animation.seek(walker, 0, false)
    const leftAnchor = flatWalk.left.foot.getWorldPosition(new THREE.Vector3())
    const rightAnchor = flatWalk.right.foot.getWorldPosition(new THREE.Vector3())
    flatWalk.animation.seek(walker, 0.15, false)
    expect(flatWalk.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(leftAnchor)).toBeLessThan(1e-5)
    expect(flatWalk.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(rightAnchor)).toBeLessThan(1e-5)
    flatWalk.animation.dispose()

    // 3. Walking on an explicit elevated terrain height (groundY=1.5) pins on that surface.
    const elevatedWalk = bipedRig(flatClip, 1.0, (time, r) => {
      r.position.set(0, 1.5, -time * 0.6)
      return { groundY: 1.5 }
    })
    elevatedWalk.animation.seek(walker, 0, false)
    const elevAnchor = elevatedWalk.left.foot.getWorldPosition(new THREE.Vector3())
    expect(elevAnchor.y).toBeCloseTo(1.5, 4)
    elevatedWalk.animation.seek(walker, 0.15, false)
    expect(elevatedWalk.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(elevAnchor)).toBeLessThan(1e-5)
    elevatedWalk.animation.dispose()
  })

  it('does not pin feet when an idle two-legged character spins in place', () => {
    const idleTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])
    ]
    const locked = bipedRig(idleTracks, 2, (time, r) => { r.rotation.y = time * Math.PI })
    const raw = bipedRig(idleTracks, 2, (time, r) => { r.rotation.y = time * Math.PI })
    const eLocked = entity()
    const eRaw = { ...entity(), footLock: false }
    locked.animation.seek(eLocked, 1.0, false)
    raw.root.rotation.y = Math.PI
    raw.animation.seek(eRaw, 1.0, false)
    expect(locked.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(raw.left.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    expect(locked.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(raw.right.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    locked.animation.dispose(); raw.animation.dispose()
  })

  it('does not pin feet when the animated skeleton (Hips) spins in place with a stationary entity root', () => {
    const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0)
    const q90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const q180 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
    const spinTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 1.0, 0, 0, 1.0, 0]),
      new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 0.5, 1.0], [
        ...q0.toArray(),
        ...q90.toArray(),
        ...q180.toArray()
      ])
    ]
    const locked = bipedRig(spinTracks, 1.0)
    const raw = bipedRig(spinTracks, 1.0)
    const eLocked = entity()
    const eRaw = { ...entity(), footLock: false }

    locked.animation.seek(eLocked, 0.5, false)
    raw.animation.seek(eRaw, 0.5, false)

    const leftErr = locked.left.foot
      .getWorldPosition(new THREE.Vector3())
      .distanceTo(raw.left.foot.getWorldPosition(new THREE.Vector3()))
    const rightErr = locked.right.foot
      .getWorldPosition(new THREE.Vector3())
      .distanceTo(raw.right.foot.getWorldPosition(new THREE.Vector3()))
    expect(leftErr).toBeLessThan(0.02)
    expect(rightErr).toBeLessThan(0.02)

    // Unordered seeks stay deterministic and match a fresh rig.
    for (const t of [0.25, 0.75, 0.5, 0, 0.5]) {
      const fresh = bipedRig(spinTracks, 1.0)
      fresh.animation.seek(eLocked, t, false)
      locked.animation.seek(eLocked, t, false)
      expect(locked.left.foot.getWorldPosition(new THREE.Vector3()).toArray()).toEqual(
        fresh.left.foot.getWorldPosition(new THREE.Vector3()).toArray()
      )
      fresh.animation.dispose()
    }
    locked.animation.dispose(); raw.animation.dispose()

    // Forward root-motion walk in Hips (stationary entity root, pelvis yaw sway while translating) still pins,
    // both with hasMarks=false and with hasMarks=true (where stage cancels horizontal root motion during ease-in).
    const qSway = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.12)
    const walkRootTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 1.0, 0, 0, 1.0, -0.6]),
      new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 0.5, 1.0], [
        ...q0.toArray(),
        ...qSway.toArray(),
        ...q0.toArray()
      ])
    ]
    for (const hasMarks of [false, true]) {
      const rmWalk = bipedRig(walkRootTracks, 1.0)
      rmWalk.animation.seek(eLocked, 0, hasMarks)
      const rmAnchor = rmWalk.left.foot.getWorldPosition(new THREE.Vector3())
      rmWalk.animation.seek(eLocked, 0.12, hasMarks)
      expect(rmWalk.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(rmAnchor)).toBeLessThan(1e-5)
      rmWalk.animation.dispose()
    }
  })

  it('does not pin feet when an entity is mounted via attachedTo or boarding attachTo', () => {
    const idleTracks = [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])
    ]
    // Case 1: married via entity.attachedTo
    const marriedLocked = bipedRig(idleTracks, 2, (time, r) => { r.position.x = time * 2 })
    const marriedRaw = bipedRig(idleTracks, 2, (time, r) => { r.position.x = time * 2 })
    const eMarried = Object.assign(entity(), { attachedTo: 'bus_1', attachedLocal: { x: 0, y: 0, z: 0, rotY: 0 } })
    const eMarriedRaw = { ...eMarried, footLock: false }
    marriedLocked.animation.seek(eMarried, 0.5, false)
    marriedRaw.root.position.x = 1.0
    marriedRaw.animation.seek(eMarriedRaw, 0.5, false)
    expect(marriedLocked.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(marriedRaw.left.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    expect(marriedLocked.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(marriedRaw.right.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    marriedLocked.animation.dispose(); marriedRaw.animation.dispose()

    // Case 2: boarding via mark.attachTo evaluated by ShotEvaluator
    const doc = createProject('Boarding')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    shot.duration = 4
    const bus = createEntity('vehicle.bus', 'Bus', { x: 0, y: 0, z: 0 })
    const rider = Object.assign(createEntity('custom.rider', 'Rider', { x: 0, y: 0, z: -2 }), { footLock: true })
    scene.entities.push(bus, rider)
    scene.blocking[0]!.tracks.push(
      {
        entityId: bus.id,
        marks: [
          createActorMark({ x: 0, y: 0, z: 0 }, 0, 'stand'),
          createActorMark({ x: 0, y: 0, z: 0 }, 1, 'stand'),
          createActorMark({ x: 6, y: 0, z: 0 }, 3, 'walk')
        ]
      },
      {
        entityId: rider.id,
        marks: [
          createActorMark({ x: 0, y: 0, z: -2 }, 0, 'walk'),
          Object.assign(createActorMark({ x: 0, y: 0, z: 0 }, 1, 'walk'), { attachTo: bus.id })
        ]
      }
    )
    const evaluator = new ShotEvaluator(scene, shot)
    const syncPose = (time: number, r: THREE.Group) => {
      const pose = evaluator.evaluate(time).entities.find(es => es.entityId === rider.id)!
      r.position.set(pose.position.x, pose.position.y, pose.position.z)
      r.rotation.y = pose.heading
      return { attached: evaluator.isEntityAttached(rider.id, time) }
    }
    const boardLocked = bipedRig(idleTracks, 2, syncPose)
    const boardRaw = bipedRig(idleTracks, 2, syncPose)
    boardLocked.animation.seek(rider, 2.0, true)
    syncPose(2.0, boardRaw.root)
    boardRaw.animation.seek({ ...rider, footLock: false }, 2.0, true)
    expect(boardLocked.left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(boardRaw.left.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    expect(boardLocked.right.foot.getWorldPosition(new THREE.Vector3()).distanceTo(boardRaw.right.foot.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-5)
    boardLocked.animation.dispose(); boardRaw.animation.dispose()
  })

  it('caches the 60 Hz contact table for O(N) playback, unordered determinism, and invalidates on changes', () => {
    const walkTracks = [
      new THREE.VectorKeyframeTrack('LeftUpLeg.position', [0, 0.25, 0.5, 0.75, 1.0], [
        -0.15, 0, 0,
        -0.15, 0.15, 0,
        -0.15, 0, 0,
        -0.15, 0, 0,
        -0.15, 0, 0
      ]),
      new THREE.VectorKeyframeTrack('RightUpLeg.position', [0, 0.25, 0.5, 0.75, 1.0], [
        0.15, 0, 0,
        0.15, 0, 0,
        0.15, 0, 0,
        0.15, 0.15, 0,
        0.15, 0, 0
      ])
    ]
    let evalCount = 0
    const cached = bipedRig(walkTracks, 1.0, (time, r) => {
      evalCount++
      r.position.z = -time * 1.2
    })
    const e = entity()
    // 61 frames at 30 fps across 2 seconds (= 121 60 Hz ticks).
    for (let f = 0; f <= 60; f++) {
      cached.animation.seek(e, f / 30, false)
    }
    expect(evalCount).toBeLessThan(260)

    // Unordered seeks inside already-cached range should hit the cache (1 evaluation per seek).
    const beforeUnordered = evalCount
    const probeTimes = [1.6, 0.2, 1.1, 1.6, 0, 2.0, 0.7]
    for (const time of probeTimes) {
      const fresh = bipedRig(walkTracks, 1.0, (t, r) => { r.position.z = -t * 1.2 })
      fresh.animation.seek(e, time, false)
      cached.animation.seek(e, time, false)
      for (const side of ['left', 'right'] as const) {
        for (const bone of ['hip', 'knee', 'foot'] as const) {
          fresh[side][bone].updateWorldMatrix(true, false)
          cached[side][bone].updateWorldMatrix(true, false)
          expect(cached[side][bone].matrixWorld.elements).toEqual(fresh[side][bone].matrixWorld.elements)
        }
      }
      fresh.animation.dispose()
    }
    expect(evalCount - beforeUnordered).toBeLessThanOrEqual(probeTimes.length)

    // Mutating animation settings invalidates the contact cache and matches a fresh rig.
    e.animationOffset = 0.4
    e.animationSpeed = 1.5
    const freshUpdated = bipedRig(walkTracks, 1.0, (t, r) => { r.position.z = -t * 1.2 })
    freshUpdated.animation.seek(e, 1.2, false)
    cached.animation.seek(e, 1.2, false)
    for (const side of ['left', 'right'] as const) {
      for (const bone of ['hip', 'knee', 'foot'] as const) {
        freshUpdated[side][bone].updateWorldMatrix(true, false)
        cached[side][bone].updateWorldMatrix(true, false)
        expect(cached[side][bone].matrixWorld.elements).toEqual(freshUpdated[side][bone].matrixWorld.elements)
      }
    }
    freshUpdated.animation.dispose()
    cached.animation.dispose()
  })

  it('does not let footLock seek overwrite gizmo drag, group drag, or puppeteering in SceneManager.applyTime', () => {
    const doc = createProject('GizmoDrag')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    const actor = Object.assign(createEntity('custom.hero', 'Hero', { x: 0, y: 0, z: 0 }), {
      sourceFile: 'assets/hero.glb',
      footLock: true
    })
    scene.entities.push(actor)
    const evaluator = new ShotEvaluator(scene, shot)

    const tracks = [new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])]
    const view = bipedRig(tracks, 2, (time, r) => {
      const pose = evaluator.evaluate(time).entities.find(es => es.entityId === actor.id)
      if (!pose) return
      r.position.set(pose.position.x, pose.position.y, pose.position.z)
      r.rotation.y = pose.heading
    })
    const visual = {
      entity: actor,
      built: { group: view.stage, setTint: () => undefined },
      orient: new THREE.Group(),
      root: view.root,
      animation: view.animation
    }

    const runApplyTime = (opts: { dragging?: boolean; dragObject?: THREE.Object3D | null; groupDrag?: boolean; puppeteering?: boolean }) => {
      const fake = {
        evaluator,
        shot,
        docScene: scene,
        sceneRevision: 1,
        visuals: new Map([[actor.id, visual]]),
        transform: { dragging: Boolean(opts.dragging), object: opts.dragObject ?? null },
        dragStart: opts.groupDrag ? new Map([[actor.id, { pos: new THREE.Vector3(0, 0, 0), rotY: 0 }]]) : null,
        dragAnchorId: null,
        recTarget: opts.puppeteering ? actor.id : 'camera',
        shotCam: new THREE.PerspectiveCamera(),
        cameraBody: new THREE.Group(),
        currentState: () => ({ recording: Boolean(opts.puppeteering) }),
        modelUsesBlocking: () => false,
        entityHasTrack: () => false,
        updateVfxCues: () => undefined
      }
      ;(SceneManager.prototype as unknown as { applyTime(t: number): void }).applyTime.call(fake, 0.5)
    }

    // 1. Direct gizmo drag on visual.root
    view.root.position.set(4.5, 0, -2.25)
    view.root.rotation.y = 0.75
    runApplyTime({ dragging: true, dragObject: view.root })
    expect(view.root.position.toArray()).toEqual([4.5, 0, -2.25])
    expect(view.root.rotation.y).toBeCloseTo(0.75)

    // 2. Group gizmo drag via dragStart
    view.root.position.set(-3, 0, 1.5)
    view.root.rotation.y = -0.4
    runApplyTime({ dragging: true, groupDrag: true })
    expect(view.root.position.toArray()).toEqual([-3, 0, 1.5])
    expect(view.root.rotation.y).toBeCloseTo(-0.4)

    // 3. Live puppeteering recording
    view.root.position.set(2.1, 0, -6.4)
    view.root.rotation.y = 1.2
    runApplyTime({ puppeteering: true })
    expect(view.root.position.toArray()).toEqual([2.1, 0, -6.4])
    expect(view.root.rotation.y).toBeCloseTo(1.2)

    view.animation.dispose()
  })

  it.each([false, true])(
    'keeps animating model clip during gizmo drag, group drag, and puppeteering without overwriting root (footLock=%s)',
    (footLock) => {
      const doc = createProject('DragAnim')
      const scene = doc.scenes[0]!
      const shot = scene.shots[0]!
      const actor = Object.assign(createEntity('custom.hero', 'Hero', { x: 0, y: 0, z: 0 }), {
        sourceFile: 'assets/hero.glb',
        footLock
      })
      scene.entities.push(actor)
      const evaluator = new ShotEvaluator(scene, shot)

      // Two-legged rig whose Hips.y rises from 1.0 at t=0 to 1.4 at t=2 (so t=0.5 -> 1.1).
      const tracks = [new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.4, 0])]
      const view = bipedRig(tracks, 2, (time, r) => {
        const pose = evaluator.evaluate(time).entities.find(es => es.entityId === actor.id)
        if (!pose) return
        r.position.set(pose.position.x, pose.position.y, pose.position.z)
        r.rotation.y = pose.heading
      })
      const visual = {
        entity: actor,
        built: { group: view.stage, setTint: () => undefined },
        orient: new THREE.Group(),
        root: view.root,
        animation: view.animation
      }

      const runApplyTime = (
        t: number,
        opts: { dragging?: boolean; dragObject?: THREE.Object3D | null; groupDrag?: boolean; puppeteering?: boolean } = {}
      ) => {
        const fake = {
          evaluator,
          shot,
          docScene: scene,
          sceneRevision: 1,
          visuals: new Map([[actor.id, visual]]),
          transform: { dragging: Boolean(opts.dragging), object: opts.dragObject ?? null },
          dragStart: opts.groupDrag ? new Map([[actor.id, { pos: new THREE.Vector3(0, 0, 0), rotY: 0 }]]) : null,
          dragAnchorId: null,
          recTarget: opts.puppeteering ? actor.id : 'camera',
          shotCam: new THREE.PerspectiveCamera(),
          cameraBody: new THREE.Group(),
          currentState: () => ({ recording: Boolean(opts.puppeteering) }),
          modelUsesBlocking: () => false,
          entityHasTrack: () => false,
          updateVfxCues: () => undefined
        }
        ;(SceneManager.prototype as unknown as { applyTime(time: number): void }).applyTime.call(fake, t)
      }

      // Baseline at t=0 (not dragging; plants feet when footLock=true)
      runApplyTime(0)
      const hipsY0 = view.hips.position.y
      expect(hipsY0).toBeCloseTo(1.0, 5)

      // 1. Direct gizmo drag at t=0.5
      view.root.position.set(4.5, 0, -2.25)
      view.root.rotation.y = 0.75
      runApplyTime(0.5, { dragging: true, dragObject: view.root })
      expect(view.root.position.toArray()).toEqual([4.5, 0, -2.25])
      expect(view.root.rotation.y).toBeCloseTo(0.75)
      expect(view.hips.position.y).toBeCloseTo(1.1, 5)
      expect(view.hips.position.y).toBeGreaterThan(hipsY0 + 0.05)
      // Feet follow the dragged root cleanly (prior foot-lock IK restored, not pulling back to origin).
      expect(view.left.foot.getWorldPosition(new THREE.Vector3()).x).toBeGreaterThan(4.0)

      // 2. Group drag at t=0.5
      runApplyTime(0)
      view.root.position.set(-3, 0, 1.5)
      view.root.rotation.y = -0.4
      runApplyTime(0.5, { dragging: true, groupDrag: true })
      expect(view.root.position.toArray()).toEqual([-3, 0, 1.5])
      expect(view.root.rotation.y).toBeCloseTo(-0.4)
      expect(view.hips.position.y).toBeCloseTo(1.1, 5)

      // 3. Puppeteering / recording at t=0.5
      runApplyTime(0)
      view.root.position.set(2.1, 0, -6.4)
      view.root.rotation.y = 1.2
      runApplyTime(0.5, { puppeteering: true })
      expect(view.root.position.toArray()).toEqual([2.1, 0, -6.4])
      expect(view.root.rotation.y).toBeCloseTo(1.2)
      expect(view.hips.position.y).toBeCloseTo(1.1, 5)

      view.animation.dispose()
    }
  )

  it('preserves the original forward knee bend plane and uses entity heading fallback for straight legs', () => {
    const distance = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

    // Character facing -Z: animated knee is slightly forward (-Z), reachable target sits further in -Z so hip->target passes in front of animated knee.
    const hip = { x: 0, y: 0.95, z: 0 }
    const knee = { x: 0, y: 0.475, z: -0.05 }
    const foot = { x: 0, y: 0, z: 0 }
    const target = { x: 0, y: 0.15, z: -0.30 }
    const solved = solveTwoBoneIK(hip, knee, foot, target)
    // Midpoint of hip->target has z = -0.15; knee must stay forward (< -0.25), not flip behind (> 0).
    expect(solved.knee.z).toBeLessThan(-0.25)
    expect(distance(hip, solved.knee)).toBeCloseTo(distance(hip, knee), 10)
    expect(distance(solved.knee, solved.foot)).toBeCloseTo(distance(knee, foot), 10)

    // Straight leg fallback must respect entity heading (default heading 0 -> -Z; heading PI/2 -> -X).
    const sHip = { x: 0, y: 1.0, z: 0 }, sKnee = { x: 0, y: 0.5, z: 0 }, sFoot = { x: 0, y: 0, z: 0 }
    const straightDefault = solveTwoBoneIK(sHip, sKnee, sFoot, { x: 0, y: 0.15, z: 0 })
    expect(straightDefault.knee.z).toBeLessThan(-0.1)

    const straightLeft = solveTwoBoneIK(sHip, sKnee, sFoot, { x: 0, y: 0.15, z: 0 }, { x: -1, y: 0, z: 0 })
    expect(straightLeft.knee.x).toBeLessThan(-0.1)
    expect(Math.abs(straightLeft.knee.z)).toBeLessThan(1e-6)

    // End-to-end two-legged straight rig rotated to heading PI/2 (-X): FootLock bends knees toward -X, not +Z.
    const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
    const hips = new THREE.Bone()
    hips.name = 'Hips'; hips.position.set(0, 1.0, 0)
    const makeStraightLeg = (side: 'Left' | 'Right', x: number) => {
      const h = new THREE.Bone(), k = new THREE.Bone(), f = new THREE.Bone()
      h.name = `${side}UpLeg`; k.name = `${side}Leg`; f.name = `${side}Foot`
      h.position.set(x, 0, 0); k.position.set(0, -0.5, 0); f.position.set(0, -0.5, 0)
      h.add(k); k.add(f); hips.add(h)
      return { h, k, f }
    }
    const left = makeStraightLeg('Left', -0.15)
    makeStraightLeg('Right', 0.15)
    model.add(hips); stage.add(model); root.add(stage)
    const clip = new THREE.AnimationClip('Dip', 1, [
      new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 1.0, 0, 0, 1.0, 0])
    ])
    const anim = new ModelAnimation(stage, model, [clip], time => {
      root.rotation.y = Math.PI / 2 // forward = (-1, 0, 0)
      root.position.set(0, -time * 0.3, 0)
    })
    anim.seek(entity(), 0.5, false)
    const hipW = left.h.getWorldPosition(new THREE.Vector3())
    const kneeW = left.k.getWorldPosition(new THREE.Vector3())
    const footW = left.f.getWorldPosition(new THREE.Vector3())
    const midX = (hipW.x + footW.x) / 2
    const midZ = (hipW.z + footW.z) / 2
    // Knee must bend forward along -X (x < midX), not sideways along +Z.
    expect(kneeW.x).toBeLessThan(midX - 0.05)
    expect(Math.abs(kneeW.z - midZ)).toBeLessThan(0.05)
    anim.dispose()
  })

  it.each([
    ['Biped', ['Bip01 L Thigh', 'Bip01 L Calf', 'Bip01 L Foot'], ['Bip01 R Thigh', 'Bip01 R Calf', 'Bip01 R Foot']],
    ['Prefix', ['LUpLeg', 'LLeg', 'LFoot'], ['RUpLeg', 'RLeg', 'RFoot']],
    ['Suffix', ['UpLegL', 'LegL', 'FootL'], ['UpLegR', 'LegR', 'FootR']],
    ['IndexedSuffix', ['UpLegL_01', 'LegL_01', 'FootL_01'], ['UpLegR_01', 'LegR_01', 'FootR_01']],
    ['Spanish', ['Muslo_Izq', 'Pierna_Izq', 'Pie_Izq'], ['Muslo_Der', 'Pierna_Der', 'Pie_Der']]
  ])('detects non-Mixamo bilateral leg rigs (%s) and pins grounded feet', (_label, leftNames, rightNames) => {
    const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
    const hips = new THREE.Bone(); hips.name = 'Hips'; hips.position.set(0, 1.0, 0)
    const build = (names: string[], x: number) => {
      const hip = new THREE.Bone(), knee = new THREE.Bone(), foot = new THREE.Bone()
      hip.name = names[0]!; knee.name = names[1]!; foot.name = names[2]!
      hip.position.set(x, 0, 0); knee.position.set(0, -0.5, -0.05); foot.position.set(0, -0.5, 0.05)
      hip.add(knee); knee.add(foot); hips.add(hip)
      return { hip, knee, foot }
    }
    const left = build(leftNames, -0.15)
    build(rightNames, 0.15)
    model.add(hips); stage.add(model); root.add(stage)
    const clip = new THREE.AnimationClip('Walk', 2, [new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])])
    const anim = new ModelAnimation(stage, model, [clip], time => { root.position.x = time * 0.2 })
    expect(anim.footLockAvailable).toBe(true)
    const e = entity()
    anim.seek(e, 0, false)
    const anchor = left.foot.getWorldPosition(new THREE.Vector3())
    anim.seek(e, 0.3, false)
    expect(left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)).toBeLessThan(1e-6)
    anim.dispose()
  })

  it('skips twist, IK, _End, and Collider/Holder bones when resolving leg chains', () => {
    // 1. Twist bones between thigh/calf and calf/foot (Unreal/Rigify pattern)
    const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
    const pelvis = new THREE.Bone(); pelvis.name = 'pelvis'; pelvis.position.set(0, 1.0, 0)
    const makeTwistLeg = (s: 'l' | 'r', x: number) => {
      const thigh = new THREE.Bone(), thighTwist = new THREE.Bone()
      const calf = new THREE.Bone(), calfTwist = new THREE.Bone(), foot = new THREE.Bone()
      thigh.name = `thigh_${s}`; thighTwist.name = `thigh_twist_01_${s}`
      calf.name = `calf_${s}`; calfTwist.name = `calf_twist_01_${s}`; foot.name = `foot_${s}`
      thigh.position.set(x, 0, 0)
      thighTwist.position.set(0, -0.25, -0.025)
      calf.position.set(0, -0.25, -0.025)
      calfTwist.position.set(0, -0.25, 0.025)
      foot.position.set(0, -0.25, 0.025)
      thigh.add(thighTwist); thighTwist.add(calf); calf.add(calfTwist); calfTwist.add(foot); pelvis.add(thigh)
      return { thigh, thighTwist, calf, calfTwist, foot }
    }
    const left = makeTwistLeg('l', -0.15)
    makeTwistLeg('r', 0.15)
    model.add(pelvis); stage.add(model); root.add(stage)
    const clip = new THREE.AnimationClip('TwistWalk', 2, [new THREE.VectorKeyframeTrack('pelvis.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])])
    const anim = new ModelAnimation(stage, model, [clip], time => { root.position.x = time * 0.2 })
    expect(anim.footLockAvailable).toBe(true)
    const e = entity()
    anim.seek(e, 0, false)
    const anchor = left.foot.getWorldPosition(new THREE.Vector3())
    anim.seek(e, 0.4, false)
    expect(left.foot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)).toBeLessThan(1e-6)
    // Twist bones must stay unrotated (identity), while thigh and calf solve the IK.
    expect(left.calfTwist.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
    expect(left.thighTwist.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
    expect(left.calf.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(1e-3)
    anim.dispose()

    // 2. IK, _End, and Collider/Holder helpers before real foot must be ignored, and "der" in Collider/Holder must NOT match right leg.
    const auxModel = new THREE.Group(), auxStage = new THREE.Group(), auxRoot = new THREE.Group()
    const auxHips = new THREE.Bone(); auxHips.name = 'Hips'; auxHips.position.set(0, 1.0, 0)
    // Helper bones appearing earlier in traversal
    for (const helperName of ['LeftFootIK', 'LeftFoot_End', 'LeftFoot_Collider', 'LeftFootHolder']) {
      const h = new THREE.Bone(), k = new THREE.Bone(), f = new THREE.Bone()
      h.name = `${helperName}_Parent`; k.name = `${helperName}_Mid`; f.name = helperName
      h.position.set(-0.15, 0, 0); k.position.set(0, -0.5, 0); f.position.set(0, -0.5, 0)
      h.add(k); k.add(f); auxHips.add(h)
    }
    // Only ONE real leg (Left) -> Collider/Holder must NOT spoof the right leg!
    const realLHip = new THREE.Bone(), realLKnee = new THREE.Bone(), realLFoot = new THREE.Bone()
    realLHip.name = 'LeftUpLeg'; realLKnee.name = 'LeftLeg'; realLFoot.name = 'LeftFoot'
    realLHip.position.set(-0.15, 0, 0); realLKnee.position.set(0, -0.5, -0.05); realLFoot.position.set(0, -0.5, 0.05)
    realLHip.add(realLKnee); realLKnee.add(realLFoot); auxHips.add(realLHip)
    auxModel.add(auxHips); auxStage.add(auxModel); auxRoot.add(auxStage)
    const oneRealAnim = new ModelAnimation(auxStage, auxModel, [])
    expect(oneRealAnim.footLockAvailable).toBe(false)
    oneRealAnim.dispose()

    // Now add real Right leg (with an IK helper parented between calf and foot): must skip LeftFootIK/_End/_Collider and resolve both real legs.
    const realRHip = new THREE.Bone(), realRKnee = new THREE.Bone(), rIk = new THREE.Bone(), realRFoot = new THREE.Bone()
    realRHip.name = 'RightUpLeg'; realRKnee.name = 'RightLeg'; rIk.name = 'RightLeg_IK'; realRFoot.name = 'RightFoot'
    realRHip.position.set(0.15, 0, 0); realRKnee.position.set(0, -0.5, -0.05); rIk.position.set(0, 0, 0); realRFoot.position.set(0, -0.5, 0.05)
    realRHip.add(realRKnee); realRKnee.add(rIk); rIk.add(realRFoot); auxHips.add(realRHip)
    const auxClip = new THREE.AnimationClip('AuxWalk', 2, [new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 1.0, 0, 0, 1.0, 0])])
    const twoRealAnim = new ModelAnimation(auxStage, auxModel, [auxClip], time => { auxRoot.position.x = time * 0.2 })
    expect(twoRealAnim.footLockAvailable).toBe(true)
    twoRealAnim.seek(e, 0, false)
    const realAnchor = realLFoot.getWorldPosition(new THREE.Vector3())
    twoRealAnim.seek(e, 0.3, false)
    expect(realLFoot.getWorldPosition(new THREE.Vector3()).distanceTo(realAnchor)).toBeLessThan(1e-6)
    expect(rIk.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
    twoRealAnim.dispose()
  })

  it('preflight silences foot-sliding warning only when footLockAvailable is true', async () => {
    const doc = createProject('PreflightFeet')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    shot.duration = 4
    const modelEnt = Object.assign(createEntity('custom.walker', 'Walker', { x: 0, y: 0, z: 0 }), {
      sourceFile: 'assets/walker.glb',
      footLock: true
    })
    scene.entities.push(modelEnt)
    scene.blocking[0]!.tracks.push({
      entityId: modelEnt.id,
      marks: [
        createActorMark({ x: 0, y: 0, z: 0 }, 0, 'walk'),
        createActorMark({ x: 8.4, y: 0, z: 0 }, 2, 'walk')
      ]
    })

    let available = false
    registerSceneManager({
      modelRootMotion: () => ({ clipName: 'Walk', rootSpeed: 1.4 }),
      modelFootLockAvailable: () => available
    } as unknown as SceneManager)
    try {
      const [warned] = await prepareShotExports(scene, [shot], getProfile('seedance-2'), true, '/proj')
      expect(warned!.report.warnings.some(w => /foot sliding/i.test(w))).toBe(true)

      available = true
      const [silenced] = await prepareShotExports(scene, [shot], getProfile('seedance-2'), true, '/proj')
      expect(silenced!.report.warnings.some(w => /foot sliding/i.test(w))).toBe(false)
    } finally {
      registerSceneManager(null)
    }
  })
})
