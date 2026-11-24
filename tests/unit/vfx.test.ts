import { describe, expect, it } from 'vitest'
import { verticalFov } from '@engine/camera'
import { ShotEvaluator } from '@engine/evaluate'
import { generateMarcosPrompt } from '@engine/prompt-marcos'
import { createCameraMark, createEntity, createProject, parseProject, serializeProject } from '@engine/schema'
import { evaluateCameraJolt, evaluateFlashCue, evaluateSmokeCue } from '@engine/vfx'
import type { VfxCue } from '@engine/types'

describe('shot.vfxCues — deterministic 480p-legible impact cues', () => {
  it('sizes flash >= 50px on a 270px 480p frame even at 18m and steps white -> yellow -> orange', () => {
    const cue: VfxCue = {
      id: 'vfx_1',
      kind: 'flash',
      time: 2.0,
      duration: 0.16,
      position: { x: 0, y: 1.5, z: -15 },
      seed: 42
    }
    const camPos = { x: 0, y: 1.5, z: 3 } // 18m away
    const vfov = verticalFov('super35', 35, '9:16')
    const aspect = 9 / 16

    expect(evaluateFlashCue(cue, 1.99, camPos, vfov, aspect, 270)).toBeNull()
    expect(evaluateFlashCue(cue, 2.16, camPos, vfov, aspect, 270)).toBeNull()

    const f0 = evaluateFlashCue(cue, 2.01, camPos, vfov, aspect, 270)!
    const f1 = evaluateFlashCue(cue, 2.08, camPos, vfov, aspect, 270)!
    const f2 = evaluateFlashCue(cue, 2.14, camPos, vfov, aspect, 270)!
    expect(f0.coreColor).toBe('#ffffff')
    expect(f1.coreColor).toBe('#fde047')
    expect(f2.coreColor).toBe('#fb923c')

    const worldWidthAt18m = 2 * 18 * Math.tan(vfov / 2) * aspect
    const projectedPx = ((f0.radius * 2) / worldWidthAt18m) * 270
    expect(projectedPx).toBeGreaterThanOrEqual(50)
  })

  it('evaluates dense dark wind-tilted smoke purely from (t, seed) with zero seek-order drift', () => {
    const cue: VfxCue = {
      id: 'vfx_smoke',
      kind: 'smoke',
      time: 1.5,
      duration: 2.5,
      position: { x: 1, y: 1.2, z: -4 },
      seed: 777,
      wind: { x: 1.2, z: -0.4 }
    }
    expect(evaluateSmokeCue(cue, 1.49)).toBeNull()
    const atImpact = evaluateSmokeCue(cue, 1.5)!
    expect(atImpact.puffs.length).toBeGreaterThanOrEqual(8)
    // Dense dark base (#141414-#232323, opacity >= 0.85) born right at impact origin.
    expect(atImpact.puffs[0]!.opacity).toBeGreaterThanOrEqual(0.85)
    expect(atImpact.puffs[0]!.color).toMatch(/^#(141414|191919|1e1e1e|232323)$/)
    expect(Math.hypot(atImpact.puffs[0]!.x - 1, atImpact.puffs[0]!.y - 1.2)).toBeLessThan(0.15)

    // Seek-order invariance: sample 2.7s after 1.5s vs after 3.9s.
    const a = evaluateSmokeCue(cue, 2.7)!
    evaluateSmokeCue(cue, 3.9)
    const b = evaluateSmokeCue(cue, 2.7)!
    expect(b).toEqual(a)
    // Wind drifts smoke +X and rises +Y.
    expect(a.puffs[0]!.x).toBeGreaterThan(1.5)
    expect(a.puffs[0]!.y).toBeGreaterThan(1.8)
  })

  it('applies cameraJolt in ShotEvaluator, round-trips vfxCues, and syncs Physics and contact lines', () => {
    const doc = createProject('Impact')
    const scene = doc.scenes[0]!, shot = scene.shots[0]!
    shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 3 }, 0, 0, 0, 35)]
    const knight = createEntity('person.man', 'Knight', { x: 0, y: 0, z: -3 })
    knight.label = { text: 'CABALLERO', color: '#3b82f6' }
    scene.entities.push(knight)

    shot.vfxCues = [
      { id: 'c1', kind: 'flash', time: 2.4, duration: 0.16, position: { x: 0, y: 1.3, z: -3 }, seed: 11, label: 'arrow hit on chestplate' },
      { id: 'c2', kind: 'smoke', time: 2.4, duration: 2.0, position: { x: 0, y: 1.3, z: -3 }, seed: 12 },
      { id: 'c3', kind: 'cameraJolt', time: 2.4, duration: 0.35, position: { x: 0, y: 1.3, z: -3 }, seed: 13 }
    ]

    const reopened = parseProject(serializeProject(doc)).doc!.scenes[0]!
    const reopenedShot = reopened.shots[0]!
    expect(reopenedShot.vfxCues).toEqual(shot.vfxCues)

    const ev = new ShotEvaluator(reopened, reopenedShot)
    expect(evaluateCameraJolt(reopenedShot.vfxCues, 2.39)).toEqual({ dx: 0, dy: 0, dz: 0, dpan: 0, dtilt: 0, droll: 0 })
    expect(evaluateCameraJolt(reopenedShot.vfxCues, 2.75)).toEqual({ dx: 0, dy: 0, dz: 0, dpan: 0, dtilt: 0, droll: 0 })
    expect(ev.evaluate(2.45).camera.position).not.toEqual(ev.evaluate(2.0).camera.position)

    const prompt = generateMarcosPrompt(reopened, reopenedShot)
    expect(prompt).toContain('At 2.4 s (arrow hit on chestplate): brief white-to-orange impact flash')
    expect(prompt).toContain('From 2.4 s: dense dark ragged smoke rises directly from the impact point')
    expect(prompt).toContain('At 2.4 s: sharp physical camera jolt synced to the exact frame of impact')
  })
})
