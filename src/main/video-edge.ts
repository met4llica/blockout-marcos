import { spawn } from 'child_process'
import { friendlyFfmpegError, resolveFfmpeg } from './ffmpeg'

/** Decode in display order and keep at most two frames in memory. */
export async function readVideoEdge(path: string, edge: 'first' | 'last', width: number, height: number): Promise<ArrayBuffer> {
  const ffmpeg = await resolveFfmpeg()
  const frameSize = width * height * 4
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,pipe',
      '-i', path, '-map', '0:v:0', '-an', '-sn',
      '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
      '-fps_mode', 'passthrough', ...(edge === 'first' ? ['-frames:v', '1'] : []),
      '-c:v', 'rawvideo', '-threads:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let pending = Buffer.alloc(frameSize), last = Buffer.alloc(frameSize), filled = 0, frames = 0, errors = ''
    child.stdout.on('data', (chunk: Buffer) => {
      for (let offset = 0; offset < chunk.length;) {
        const count = Math.min(frameSize - filled, chunk.length - offset)
        chunk.copy(pending, filled, offset, offset + count)
        filled += count
        offset += count
        if (filled === frameSize) {
          const previous = last
          last = pending
          pending = previous
          filled = 0
          frames++
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-2000) })
    child.once('error', error => reject(new Error(friendlyFfmpegError(error))))
    child.once('close', code => {
      if (code !== 0 || !frames || filled) {
        reject(new Error(errors.trim() || 'FFmpeg did not return a complete video frame.'))
        return
      }
      const data = new ArrayBuffer(frameSize)
      new Uint8Array(data).set(last)
      resolve(data)
    })
  })
}
