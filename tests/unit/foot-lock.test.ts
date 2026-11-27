import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { animationFootContact, footContact, footReleaseWeight, solveTwoBoneIK } from '../../src/engine/foot-lock'
import { createEntity, createProject, parseProject, serializeProject, validateProject } from '../../src/engine/schema'
import { ModelAnimation } from '../../src/renderer/viewport/ModelAnimation'

function rig(speed = 0.05) {
  const root = new THREE.Group(), stage = new THREE.Group(), model = new THREE.Group()
  const hip = new THREE.Bone(), knee = new THREE.Bone(), foot = new THREE.Bone()
  hip.name = 'LeftUpLeg'; knee.name = 'LeftLeg'; foot.name = 'LeftFoot'
  hip.position.set(0, 1.6, 0); knee.position.set(0, -0.8, 0.3); foot.position.set(0, -0.8, -0.3)
  hip.add(knee); knee.add(foot); model.add(hip); stage.add(model); root.add(stage)
  const clip = new THREE.AnimationClip('Slip', 2, [new THREE.VectorKeyframeTrack('LeftUpLeg.position', [0, 2], [0, 1.6, 0, 0.1, 1.6, 0])])
  const animation = new ModelAnimation(stage, model, [clip], time => { root.position.x = time * speed })
  return { root, hip, knee, foot, animation }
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
})
