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

describe('exportEntityTint & nextSubjectLabelColor', () => {
  it('strips label tint on clean label-free renders when there is a single protagonist or non-person prop, and preserves distinct tints for 2+ actors', async () => {
    const { exportEntityTint, nextSubjectLabelColor } = await import('../../src/engine/cinematography')
    const scene = createScene(1), shot = scene.shots[0]!
    const hero = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -3 })
    hero.label = { text: 'MARCOS', color: nextSubjectLabelColor(scene) }
    scene.entities.push(hero)

    const prop = createEntity('prop.bottle', 'Bottle', { x: 0.5, y: 0, z: -3 })
    prop.label = { text: 'BOTTLE', color: nextSubjectLabelColor(scene) }
    scene.entities.push(prop)

    expect(hero.label.color).not.toBe(prop.label.color)
    // Single person subject: neutral grey in reference.mp4 (showLabels=false), tinted when showLabels=true.
    expect(exportEntityTint(scene, shot, hero, false)).toBeNull()
    expect(exportEntityTint(scene, shot, prop, false)).toBeNull()
    expect(exportEntityTint(scene, shot, hero, true)).toBe(hero.label.color)

    // Add a second person subject: silhouettes keep their distinct colors, prop stays neutral.
    const rival = createEntity('person.woman', 'Rival', { x: 1, y: 0, z: -3 })
    rival.label = { text: 'RIVAL', color: nextSubjectLabelColor(scene) }
    scene.entities.push(rival)

    expect(exportEntityTint(scene, shot, hero, false)).toBe(hero.label.color)
    expect(exportEntityTint(scene, shot, rival, false)).toBe(rival.label.color)
    expect(exportEntityTint(scene, shot, prop, false)).toBeNull()
  })
})

describe('overhead top-down camera angle', () => {
  it('classifies steep bird-eye / zenith cameras as overhead top-down instead of high-angle', () => {
    expect(describePortrait(22, 0.2)).toContain('overhead top-down view')
  })
})
