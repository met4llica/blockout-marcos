import { readFile } from 'fs/promises'
import { dirname, extname, join } from 'path'
import { normalizeProjectRelativePath } from '../shared/portable-paths'

const imageTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ktx2': 'image/ktx2'
}

/** Keep a glTF and its local sidecars portable as one project asset. */
export async function embedGltfSidecars(sourcePath: string): Promise<string> {
  type Resource = { uri?: string; mimeType?: string }
  const model = JSON.parse(await readFile(sourcePath, 'utf8')) as { buffers?: Resource[]; images?: Resource[] }
  const embed = async (resource: Resource, kind: 'buffer' | 'image'): Promise<void> => {
    const uri = resource.uri
    if (uri === undefined || uri.startsWith('data:')) return
    const path = normalizeProjectRelativePath(decodeURIComponent(uri))
    if (!path || /[:?#]/.test(path)) throw new Error(`Expected a local glTF resource: ${uri}`)
    const data = await readFile(join(dirname(sourcePath), path))
    const mime = kind === 'buffer' ? 'application/octet-stream'
      : resource.mimeType ?? imageTypes[extname(path).toLowerCase()]
    if (!mime) throw new Error(`Unsupported glTF image type: ${uri}`)
    resource.uri = `data:${mime};base64,${data.toString('base64')}`
  }
  await Promise.all([
    ...(model.buffers ?? []).map(resource => embed(resource, 'buffer')),
    ...(model.images ?? []).map(resource => embed(resource, 'image'))
  ])
  return JSON.stringify(model)
}
