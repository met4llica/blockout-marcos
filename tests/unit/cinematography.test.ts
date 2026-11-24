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

describe('cinematographyPreflightWarnings — 9:16 & Seedance preflight checks', () => {
  it('flags >2s frozen sticks+stand shots, gait speed mismatches, 9:16 head clipping, and UI dead-zone intrusion', async () => {
    const { cinematographyPreflightWarnings } = await import('../../src/engine/cinematography')
    const { createActorMark } = await import('../../src/engine/schema')

    // 1) Frozen sticks + standing actor > 2s
    const scene1 = createScene(1), shot1 = scene1.shots[0]!
    shot1.duration = 4
    const hero1 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -4 })
    hero1.label = { text: 'MARCOS', color: '#3b82f6' }
    scene1.entities.push(hero1)
    shot1.camera.marks = [createCameraMark({ x: 0, y: 1.4, z: 0 }, 0, 0, -0.1, 35)]
    expect(cinematographyPreflightWarnings(scene1, shot1).some(w => w.includes('Static-shot risk'))).toBe(true)

    // Adding steadicam clears static-shot risk
    shot1.camera.rig = 'steadicam'
    shot1.camera.rigIntensity = 0.5
    expect(cinematographyPreflightWarnings(scene1, shot1).some(w => w.includes('Static-shot risk'))).toBe(false)

    // 2) Head clipping + too-fast walk speed + right UI dead-zone
    const scene2 = createScene(1), shot2 = scene2.shots[0]!
    shot2.duration = 2
    const hero2 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -2 })
    hero2.label = { text: 'MARCOS', color: '#3b82f6' }
    scene2.entities.push(hero2)
    // Camera tilted too low at 2m so chest is inside frame (anchor.y ~ 0.8) while crown clips > 1.02
    shot2.camera.marks = [createCameraMark({ x: 0, y: 0.9, z: 0 }, 0, 0, 0, 35)]
    scene2.blocking[0]!.tracks.push({
      entityId: hero2.id,
      marks: [
        createActorMark({ x: 0, y: 0, z: -2 }, 0, 'walk'),
        // Sprinting 16m in 2s (8 m/s) with 'walk' gait + ending near right/bottom UI edge
        createActorMark({ x: 0.75, y: 0, z: -2 }, 0.2, 'walk')
      ]
    })
    const w2 = cinematographyPreflightWarnings(scene2, shot2)
    expect(w2.some(w => w.includes('top of head clips'))).toBe(true)
    expect(w2.some(w => w.includes('Speed ('))).toBe(true)

    // 3) UI overlay dead-zone check (subject chest placed deep in bottom UI zone y < -0.65)
    const scene3 = createScene(1), shot3 = scene3.shots[0]!
    const hero3 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -4 })
    hero3.label = { text: 'MARCOS', color: '#3b82f6' }
    scene3.entities.push(hero3)
    shot3.camera.marks = [createCameraMark({ x: 0, y: 2.35, z: 0 }, 0, 0, 0, 35)]
    expect(cinematographyPreflightWarnings(scene3, shot3).some(w => w.includes('Reels/TikTok safe-zone'))).toBe(true)
  })
})
