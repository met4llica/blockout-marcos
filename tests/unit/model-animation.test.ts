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
