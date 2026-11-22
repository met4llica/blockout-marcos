import { describe, it, expect } from 'vitest'
import { physicsLines } from '@engine/prompt-physics'
import { MOTION_PRESETS } from '@engine/motions'
import { createScene, createEntity, createActorMark, createCameraMark } from '@engine/schema'
import { generateMarcosPrompt } from '@engine/prompt-marcos'

type Beats = Parameters<typeof physicsLines>[0]
const camera = { zoom: 0, orbit: 0 }

describe('physicsLines', () => {
  it('always states weight and gravity', () => {
    const lines = physicsLines([{ start: 0, end: 2, camera, actors: [{ turn: 0, pose: false }] }] as Beats, ['Lead'], 0)
    expect(lines).toEqual(['Real weight and gravity: nothing floats or slides; bodies accelerate and decelerate naturally.'])
  })

  it('plants footsteps once per walking actor and describes the stop', () => {
    const beats = [
      { start: 0, end: 3, camera, actors: [{ travel: { x: 0, y: 0, z: 2 }, gait: 'walk', turn: 0, pose: false }] },
      { start: 3, end: 4, camera, actors: [{ travel: { x: 0, y: 0, z: 1 }, gait: 'walk', turn: 0, pose: false }] },
      { start: 4, end: 5, camera, actors: [{ turn: 0, pose: false }] }
    ] as Beats
    const lines = physicsLines(beats, ['Lead'], 0)
    expect(lines.filter(l => l.includes('every footstep plants'))).toHaveLength(1)
    expect(lines).toContain('Lead slows over the last steps and settles their weight when stopping at 4.0 s.')
  })

  it('asks for environmental reaction on impact motions only', () => {
    const fight = MOTION_PRESETS.find(p => p.category === 'fight')!
    const dance = MOTION_PRESETS.find(p => p.category === 'dance')!
    const beats = [
      { start: 1, end: 2, camera, actors: [{ turn: 0, pose: false, motion: fight.name }, { turn: 0, pose: false, motion: dance.name }] }
    ] as Beats
    const lines = physicsLines(beats, ['Lead', 'Partner'], 0)
    expect(lines).toContain(`1.0-2.0 s: Lead's ${fight.name} lands with weight; the environment reacts at the contact point in the same frame [EDIT: dust, debris, water or cloth].`)
    expect(lines.some(l => l.includes('Partner'))).toBe(false)
  })

  it('adds atmospheric perspective only with haze', () => {
    const beats = [{ start: 0, end: 1, camera, actors: [] }] as Beats
    expect(physicsLines(beats, [], 0.4).at(-1)).toMatch(/^Atmospheric perspective/)
    expect(physicsLines(beats, [], 0).some(l => l.startsWith('Atmospheric'))).toBe(false)
  })

  it('appears in the Marcos prompt before the sound block', () => {
    const scene = createScene(1), shot = scene.shots[0]!
    const actor = createEntity('person.man', 'Lead', { x: 0, y: 0, z: -6 })
    scene.entities.push(actor)
    shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 0 }, 0, Math.PI, 0, 35)]
    scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [
      createActorMark(actor.transform.position, 0, 'walk'), createActorMark({ x: 0, y: 0, z: -2 }, 3, 'stand')
    ] })
    const prompt = generateMarcosPrompt(scene, shot)
    expect(prompt.indexOf('Physics and contact')).toBeGreaterThan(-1)
    expect(prompt.indexOf('Physics and contact')).toBeLessThan(prompt.indexOf('\n\nSound'))
    expect(prompt).toContain('Lead: every footstep plants with weight')
  })
})
