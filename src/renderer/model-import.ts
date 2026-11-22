import type { Entity, V3 } from '@engine/types'
import { useStore } from './store'

export type ModelAnimationSettings = Pick<Entity, 'animationClip' | 'animationOffset' | 'animationSpeed'>

export async function importModel(
  sourcePath: string,
  position: V3,
  animation: ModelAnimationSettings = {}
): Promise<string> {
  const { projectFolder, sceneId, doc } = useStore.getState()
  if (!doc || !projectFolder || !sceneId) throw new Error('Open or save a project before importing models.')
  if (!/\.(glb|gltf|fbx)$/i.test(sourcePath)) throw new Error('Choose a GLB, glTF or FBX model.')
  const result = await window.blockout.importAsset(projectFolder, sourcePath)
  const state = useStore.getState()
  if (state.doc?.id !== doc.id || state.projectFolder !== projectFolder || state.sceneId !== sceneId) {
    throw new Error('The active project or scene changed during import.')
  }
  return state.addEntity(`custom.${result.name}`, position, {
    name: result.name,
    sourceFile: result.relativePath,
    ...animation
  })
}
