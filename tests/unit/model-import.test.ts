import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ModelAnimation } from '../../src/renderer/viewport/ModelAnimation'
import { importModel } from '../../src/renderer/model-import'
import { useStore } from '../../src/renderer/store'

const mock = vi.hoisted(() => ({ measure: vi.fn(), copy: vi.fn() }))
vi.mock('../../src/renderer/export/scene-access', () => ({
  getSceneManager: () => ({ measuredModelHeight: mock.measure, measureModelFile: mock.measure })
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  mock.copy.mockResolvedValue({ name: 'audit', relativePath: 'assets/audit.glb' })
  mock.measure.mockResolvedValue(2.5)
  vi.stubGlobal('window', { blockout: { importAsset: mock.copy } })
  useStore.getState().newProject('memory-only', 'Import audit')
  useStore.getState().setExportProgress({ running: false })
  useStore.getState().markSaved()
})
afterEach(() => vi.unstubAllGlobals())

describe('atomic model import', () => {
  it.each([175, 0.0175])('normalizes FBX height %s to 1.75m atomically unless scale is explicit', async height => {
    mock.measure.mockResolvedValue(height)
    const id = await importModel('walk.fbx', { x: 0, y: 0, z: 0 })
    const e = useStore.getState().scene()!.entities.find(e => e.id === id)!
    expect(e.transform.scale * height).toBeCloseTo(1.75)
    expect(e.params?.autoNormalizedScale).toBe(e.transform.scale)
    const explicit = await importModel('walk.fbx', { x: 0, y: 0, z: 0 }, {}, { scale: 1 })
    expect(useStore.getState().scene()!.entities.find(e => e.id === explicit)!.transform.scale).toBe(1)
  })
  it.each([0.3, 1.75, 3, NaN, 0])('preserves normal or invalid FBX height %s', async height => {
    mock.measure.mockResolvedValue(height)
    await importModel('walk.fbx', { x: 0, y: 0, z: 0 })
    expect(useStore.getState().scene()!.entities[0]!.transform.scale).toBe(1)
  })
  it('publishes final options before root measurement and undoes the entire import once', async () => {
    const stage = new THREE.Group(), model = new THREE.Group(), bone = new THREE.Bone()
    bone.name = 'Root'
    const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    mesh.add(bone)
    mesh.bind(new THREE.Skeleton([bone]))
    model.add(mesh)
    stage.add(model)
    const animation = new ModelAnimation(stage, model, [new THREE.AnimationClip('Walk', 1, [
      new THREE.VectorKeyframeTrack('Root.position', [0, 1], [0, 0, 0, 1, 0, 0])
    ])])
    const speeds: number[] = []
    const unsubscribe = useStore.subscribe(state => {
      const entity = state.scene()?.entities[0]
      if (entity) speeds.push(animation.rootMotion(entity)!.rootSpeed)
    })
    try {
      await importModel('audit.glb', { x: 0, y: 0, z: 0 }, {}, {
        scale: 3, forwardAxis: '+Z', excludeFromExport: true
      })
      expect(speeds.length).toBeGreaterThan(0)
      expect(speeds.every(speed => Math.abs(speed - 3) < 0.001)).toBe(true)
      expect(useStore.getState().scene()!.entities[0]).toMatchObject({
        transform: { scale: 3 }, forwardAxis: '+Z', excludeFromExport: true
      })
      expect(useStore.getState().undoStack).toHaveLength(1)
      useStore.getState().undo()
      expect(useStore.getState().scene()!.entities).toEqual([])
      useStore.getState().redo()
      expect(useStore.getState().scene()!.entities[0]!.transform.scale).toBe(3)
    } finally { unsubscribe(); animation.dispose() }
  })

  it('commits metadata once after measurement, preserves interleaved edits and supports complete undo/redo', async () => {
    const measurement = deferred<number>()
    mock.measure.mockReturnValue(measurement.promise)
    const pending = importModel('audit.glb', { x: 1, y: 0, z: 2 }, { animationOffset: 0.4 }, { rotationY: 1.2, label: 'Lead' })
    await vi.waitFor(() => expect(mock.measure).toHaveBeenCalled())
    const during = useStore.getState()
    expect(during.scene()!.entities).toEqual([])
    expect(during.undoStack).toEqual([])
    during.mutate('rename during import', doc => { doc.name = 'Renamed' })
    during.markSaved()
    measurement.resolve(2.5)
    const id = await pending
    const completed = useStore.getState()
    expect(completed.dirty).toBe(true)
    expect(completed.undoStack).toHaveLength(2)
    const entity = completed.scene()!.entities.find(e => e.id === id)!
    expect(entity).toMatchObject({ animationOffset: 0.4, label: { text: 'Lead' }, transform: { rotationY: 1.2 }, params: { measuredHeight: 2.5 } })
    completed.undo()
    expect(useStore.getState().doc!.name).toBe('Renamed')
    expect(useStore.getState().scene()!.entities).toEqual([])
    useStore.getState().redo()
    expect(useStore.getState().scene()!.entities).toEqual([entity])
  })

  it.each(['copy', 'measurement'])('rejects a project change during %s without modifying the replacement document', async (phase) => {
    const wait = deferred<void>()
    if (phase === 'copy') mock.copy.mockImplementation(async () => {
      await wait.promise
      return { name: 'audit', relativePath: 'assets/audit.glb' }
    })
    else mock.measure.mockImplementation(async () => { await wait.promise; return 2.5 })
    const pending = importModel('audit.glb', { x: 0, y: 0, z: 0 }, {}, { rotationY: 1 })
    const rejected = expect(pending).rejects.toThrow(/project or scene changed/i)
    await vi.waitFor(() => expect(phase === 'copy' ? mock.copy : mock.measure).toHaveBeenCalled())
    useStore.getState().newProject('other-project', 'Other')
    useStore.getState().markSaved()
    const replacement = useStore.getState().doc
    wait.resolve()
    await rejected
    expect(useStore.getState().doc).toBe(replacement)
    expect(useStore.getState().dirty).toBe(false)
    expect(useStore.getState().undoStack).toEqual([])
  })

  it('does not bypass the document lock when export starts during measurement', async () => {
    const measurement = deferred<number>()
    mock.measure.mockReturnValue(measurement.promise)
    const before = useStore.getState().doc
    const pending = importModel('audit.glb', { x: 0, y: 0, z: 0 })
    const rejected = expect(pending).rejects.toThrow(/export/i)
    await vi.waitFor(() => expect(mock.measure).toHaveBeenCalled())
    useStore.getState().setExportProgress({ running: true })
    measurement.resolve(2.5)
    await rejected
    expect(useStore.getState().doc).toBe(before)
    expect(useStore.getState().dirty).toBe(false)
  })

  it('leaves the document and undo untouched when measurement fails', async () => {
    const before = useStore.getState().doc
    mock.measure.mockRejectedValue(new Error('Invalid model'))
    await expect(importModel('audit.glb', { x: 0, y: 0, z: 0 })).rejects.toThrow('Invalid model')
    expect(useStore.getState().doc).toBe(before)
    expect(useStore.getState().undoStack).toEqual([])
  })

  it('does not coalesce two completed imports into one undo operation', async () => {
    const first = await importModel('audit.glb', { x: 0, y: 0, z: 0 })
    await importModel('audit.glb', { x: 1, y: 0, z: 0 })
    expect(useStore.getState().undoStack).toHaveLength(2)
    useStore.getState().undo()
    expect(useStore.getState().scene()!.entities.map(e => e.id)).toEqual([first])
  })
})
