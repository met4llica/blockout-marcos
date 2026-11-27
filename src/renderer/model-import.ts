import type { Entity, V3 } from '@engine/types'
import { isValidMeasuredHeight } from '@engine/assets'
import { nextSubjectLabelColor } from '@engine/cinematography'
import { createEntity } from '@engine/schema'
import { getSceneManager } from './export/scene-access'
import { useStore } from './store'

export type ModelAnimationSettings = Pick<Entity, 'animationClip' | 'animationOffset' | 'animationSpeed'>

export interface ModelImportReport {
  humanoidSkeleton: boolean
  scaleNormalized: boolean
  normalizationNote?: string
}

const importReports = new Map<string, ModelImportReport>()

export function getModelImportReport(entityId: string): ModelImportReport | undefined {
  return importReports.get(entityId)
}

export async function importModel(
  sourcePath: string,
  position: V3,
  animation: ModelAnimationSettings = {},
  extras: { label?: string; rotationY?: number; acting?: string; propsInHand?: string; scale?: number; forwardAxis?: Entity['forwardAxis']; excludeFromExport?: boolean; footLock?: boolean } = {}
): Promise<string> {
  const { projectFolder, sceneId, doc } = useStore.getState()
  if (!doc || !projectFolder || !sceneId) throw new Error('Open or save a project before importing models.')
  if (!/\.(glb|gltf|fbx)$/i.test(sourcePath)) throw new Error('Choose a GLB, glTF or FBX model.')
  const requireContext = () => {
    const state = useStore.getState()
    if (state.doc?.id !== doc.id || state.projectFolder !== projectFolder || state.sceneId !== sceneId) {
      throw new Error('The active project or scene changed during import.')
    }
    if (state.exportProgress.running) throw new Error('Cannot import models while an export is running.')
    return state
  }
  requireContext()
  const result = await window.blockout.importAsset(projectFolder, sourcePath)
  requireContext()
  const mgr = getSceneManager()
  const inspection = mgr?.inspectModelFile
    ? await mgr.inspectModelFile(projectFolder, result.relativePath)
    : mgr?.measureModelFile
      ? { height: await mgr.measureModelFile(projectFolder, result.relativePath), humanoid: false }
      : undefined
  const measuredHeight = inspection?.height
  const humanoidSkeleton = inspection?.humanoid ?? false
  const state = requireContext()
  const currentScene = state.scene()
  const label = extras.label && currentScene
    ? { text: extras.label, color: nextSubjectLabelColor(currentScene) }
    : undefined
  const entity = Object.assign(createEntity(`custom.${result.name}`, result.name, { ...position }), {
    sourceFile: result.relativePath,
    ...(label ? { label } : {}),
    ...(extras.acting ? { acting: extras.acting } : {}),
    ...(extras.propsInHand ? { propsInHand: extras.propsInHand } : {}),
    ...(extras.forwardAxis ? { forwardAxis: extras.forwardAxis } : {}),
    ...(extras.excludeFromExport !== undefined ? { excludeFromExport: extras.excludeFromExport } : {}),
    ...(extras.footLock !== undefined ? { footLock: extras.footLock } : {}),
    ...animation
  })
  const isFbx = /\.fbx$/i.test(sourcePath)
  const validHeight = isValidMeasuredHeight(measuredHeight)
  const outOfRange = validHeight && (measuredHeight > 3 || measuredHeight < 0.3)
  let scaleNormalized = false
  let normalizationNote: string | undefined
  if (extras.scale !== undefined) {
    entity.transform.scale = extras.scale
  } else if (isFbx && outOfRange && humanoidSkeleton) {
    entity.transform.scale = 1.75 / measuredHeight
    entity.params = { ...entity.params, autoNormalizedScale: entity.transform.scale }
    scaleNormalized = true
    normalizationNote = 'Auto-normalized humanoid FBX to 1.75 m.'
  } else if (isFbx && outOfRange && !humanoidSkeleton) {
    normalizationNote = 'Scale left at 1: no humanoid leg skeleton detected in FBX (pass explicit scale if needed).'
  }
  if (extras.rotationY !== undefined) entity.transform.rotationY = extras.rotationY
  if (validHeight) {
    entity.params = { ...entity.params, measuredHeight }
  }
  // Unique labels prevent independent imports from coalescing into one undo step.
  state.mutate(`import model ${entity.id}`, nextDoc => {
    const scene = nextDoc.scenes.find(s => s.id === sceneId)!
    const count = scene.entities.filter(e => e.assetId === entity.assetId).length
    if (count > 0) entity.name = `${result.name} ${count + 1}`
    scene.entities.push(entity)
  })
  importReports.set(entity.id, { humanoidSkeleton, scaleNormalized, normalizationNote })
  useStore.setState({ selection: { kind: 'entity', entityId: entity.id } })
  return entity.id
}
