import { describe, expect, it } from 'vitest'
import { verticalFov } from '../../src/engine/camera'
import { screenDescription } from '../../src/engine/cinematography'
import { ShotEvaluator } from '../../src/engine/evaluate'
import { createCameraMark, createEntity, createScene } from '../../src/engine/schema'

function describePortrait(cameraY: number, distance: number) {
  const scene = createScene(1)
  const shot = scene.shots[0]!
  const subject = createEntity('person.man', 'MARCOS', { x: 0, y: 0, z: -6 })
  scene.entities.push(subject)
  // Match the 35mm lead shot: camera framed around the center of the standing figure.
  const tilt = Math.atan2(0.9612 - cameraY, distance)
  shot.camera.marks = [createCameraMark({ x: 0, y: cameraY, z: -6 + distance }, 0, 0, tilt, 35)]
  const state = new ShotEvaluator(scene, shot).evaluate(0)
  expect(state.camera.vfov).toBe(verticalFov('super35', 35, '9:16'))
  return screenDescription(scene, shot, state)
}

describe('screenDescription camera geometry', () => {
  it('describes the vertical test shoot as full and eye-level with centered blocking', () => {
    const description = describePortrait(1.8, 4)
    expect(description).toContain('Full eye-level view')
    expect(description).toContain('at the center.')
  })

  it('recognizes a raised camera tilted down toward the subject', () => {
    expect(describePortrait(3.5, 4)).toContain('high-angle')
  })

  it('recognizes a lowered camera tilted up toward the subject', () => {
    expect(describePortrait(0.35, 2.5)).toContain('low-angle')
  })
})
