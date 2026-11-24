import { describe, expect, it } from 'vitest'
import { modelClipTime, selectModelClip } from '../../src/engine/model-animation'
import { createEntity, createProject, parseProject, serializeProject, validateProject } from '../../src/engine/schema'

describe('imported model animation', () => {
  const clips = [{ name: 'Walk' }, { name: 'Turn' }]

  it('chooses a named clip, defaults to the first clip and handles static models', () => {
    expect(selectModelClip(clips, 'Turn')).toBe(clips[1])
    expect(selectModelClip(clips)).toBe(clips[0])
    expect(selectModelClip(clips, 'Missing')).toBe(clips[0])
    expect(selectModelClip([])).toBeUndefined()
  })

  it.each([
    [1, 2, 0, 1, 1],
    [1, 2, 0.5, 3, 1.5],
    [0.5, 2, -1, 1, 1.5],
    [10, 2, 0.25, 0, 0.25],
    [4, 2, 0, 1, 0],
    [1, 0, 0, 1, 0]
  ])('seeks from shot time %s, duration %s, offset %s and speed %s', (time, duration, offset, speed, expected) => {
    expect(modelClipTime(time, duration, offset, speed)).toBe(expected)
  })

  it('preserves model settings across save and load and rejects negative speed', () => {
    const project = createProject('Test')
    const model = {
      ...createEntity('custom.test', 'Test', { x: 0, y: 0, z: 0 }),
      sourceFile: 'assets/test.glb',
      animationClip: 'Turn',
      animationOffset: -0.5,
      animationSpeed: 0
    }
    project.scenes[0]!.entities.push(model)
    expect(parseProject(serializeProject(project)).doc?.scenes[0]!.entities[0]).toEqual(model)
    model.animationSpeed = -1
    expect(validateProject(project).some(issue => issue.path.endsWith('.animationSpeed'))).toBe(true)
  })
})

  it('carries clip phase across continuation cuts, uses measuredHeight, includes animated custom models in prompts, and detects foot sliding', async () => {
    const { createContinuationShot } = await import('../../src/engine/shot-continuation')
    const { entityHeight } = await import('../../src/engine/assets')
    const { generateMarcosPrompt } = await import('../../src/engine/prompt-marcos')
    const {
      checkModelFootSliding,
      effectiveModelAnimationOffset,
      humanizeClipName,
      modelClipTime
    } = await import('../../src/engine/model-animation')

    const doc = createProject('CustomCont')
    const scene = doc.scenes[0]!
    const t1 = scene.shots[0]!
    t1.duration = 4.6
    t1.fps = 24
    const giant = createEntity('custom.titan', 'Titan', { x: 0, y: 0, z: -5 })
    giant.sourceFile = 'assets/titan.glb'
    giant.animationClip = 'Armature|Heavy_Stomp_01'
    giant.animationOffset = 0.25
    giant.animationSpeed = 1.2
    giant.params = { measuredHeight: 3.4 }
    scene.entities.push(giant)

    // Real measured height overrides the 1.7m custom fallback.
    expect(entityHeight(giant.assetId, 1, giant.params)).toBeCloseTo(3.4)
    expect(humanizeClipName(giant.animationClip)).toBe('Heavy Stomp')

    // Unlabeled animated custom model appears in Marcos prompt with its clip action instead of "empty set" / "holds".
    const prompt = generateMarcosPrompt(scene, t1)
    expect(prompt).toContain('Titan performs Heavy Stomp')
    expect(prompt).not.toContain('empty set')
    expect(prompt).not.toContain('Titan holds')

    // Continuation shot preserves exact clip phase across the cut.
    const lastTime = 109 / 24
    const t2 = createContinuationShot(scene, t1, 'T2')
    scene.shots.push(t2)
    const reopened = parseProject(serializeProject(doc)).doc!.scenes[0]!
    const endPhase = modelClipTime(lastTime, 2.3, effectiveModelAnimationOffset(giant, reopened.shots[0]!), giant.animationSpeed)
    const startPhase = modelClipTime(0, 2.3, effectiveModelAnimationOffset(giant, reopened.shots[1]!), giant.animationSpeed)
    expect(startPhase).toBeCloseTo(endPhase, 8)

    // Foot sliding detector catches large speed mismatches when root motion is cancelled.
    expect(checkModelFootSliding({
      subjectName: 'Titan',
      clipName: 'Walk',
      clipRootSpeed: 1.4,
      legSpeeds: [1.35]
    })).toBeUndefined()
    expect(checkModelFootSliding({
      subjectName: 'Titan',
      clipName: 'Walk',
      clipRootSpeed: 1.4,
      legSpeeds: [4.2]
    })).toContain('foot sliding')
  })
