import type { Entity, V3 } from '@engine/types'
import { nextSubjectLabelColor } from '@engine/cinematography'
import { getSceneManager } from './export/scene-access'
import { useStore } from './store'

export type ModelAnimationSettings = Pick<Entity, 'animationClip' | 'animationOffset' | 'animationSpeed'>

export async function importModel(
  sourcePath: string,
  position: V3,
  animation: ModelAnimationSettings = {},
  extras: { label?: string; rotationY?: number; acting?: string; propsInHand?: string } = {}
): Promise<string> {
  const { projectFolder, sceneId, doc } = useStore.getState()
  if (!doc || !projectFolder || !sceneId) throw new Error('Open or save a project before importing models.')
  if (!/\.(glb|gltf|fbx)$/i.test(sourcePath)) throw new Error('Choose a GLB, glTF or FBX model.')
  const result = await window.blockout.importAsset(projectFolder, sourcePath)
  const state = useStore.getState()
  if (state.doc?.id !== doc.id || state.projectFolder !== projectFolder || state.sceneId !== sceneId) {
    throw new Error('The active project or scene changed during import.')
  }
  const currentScene = state.scene()
  const label = extras.label && currentScene
    ? { text: extras.label, color: nextSubjectLabelColor(currentScene) }
    : undefined
  const entityId = state.addEntity(`custom.${result.name}`, position, {
    name: result.name,
    sourceFile: result.relativePath,
    ...(label ? { label } : {}),
    ...(extras.acting ? { acting: extras.acting } : {}),
    ...(extras.propsInHand ? { propsInHand: extras.propsInHand } : {}),
    ...animation
  })
  const measuredHeight = await getSceneManager()?.measuredModelHeight(entityId)
  if ((measuredHeight !== undefined && measuredHeight > 0.05) || extras.rotationY !== undefined) {
    useStore.setState((prev) => {
      if (!prev.doc) return {}
      const nextDoc = structuredClone(prev.doc)
      const entity = nextDoc.scenes.find(s => s.id === sceneId)?.entities.find(e => e.id === entityId)
      if (!entity) return {}
      if (extras.rotationY !== undefined) entity.transform.rotationY = extras.rotationY
      if (measuredHeight !== undefined && measuredHeight > 0.05) {
        entity.params = { ...entity.params, measuredHeight }
      }
      return { doc: nextDoc }
    })
  }
  return entityId
}
