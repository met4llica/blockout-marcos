import { activeVariant } from '@engine/reel'
import type { Shot } from '@engine/types'

export const VARIANT_REVIEW_SHEET = 'variant-review.jpg'
export const VARIANT_REVIEW_NOTES = 'variant-review.json'

/** For each cut, place both clean sketch frames above both decoded variant frames. */
export async function writeVariantReview(
  root: string, projectFolder: string, shots: Shot[], sketches: HTMLCanvasElement,
  cellW: number, cellH: number, captionH: number, checkCancelled: () => void
): Promise<void> {
  const cuts = []
  const sheet = document.createElement('canvas')
  const rowH = cellH + captionH
  sheet.width = sketches.width
  sheet.height = shots.length > 1 ? sketches.height * 2 : sketches.height
  const ctx = sheet.getContext('2d')!
  ctx.fillStyle = '#171717'
  ctx.fillRect(0, 0, sheet.width, sheet.height)
  ctx.fillStyle = '#ffffff'
  ctx.font = '22px sans-serif'
  if (shots.length === 1) ctx.drawImage(sketches, 0, 0)
  for (let i = 1; i < shots.length; i++) {
    const y = (i - 1) * rowH * 2
    ctx.drawImage(sketches, 0, (i - 1) * rowH, sheet.width, rowH, 0, y, sheet.width, rowH)
    const edges = []
    for (const [col, edge] of (['last', 'first'] as const).entries()) {
      checkCancelled()
      const shot = shots[i - 1 + col]!, variant = activeVariant(shot)
      const x = col * cellW, variantY = y + rowH
      let status = 'no-selection', error: string | undefined
      if (!variant && shot.activeVariantId) status = 'missing-selection'
      if (variant) {
        try {
          const pixels = await window.blockout.exportVideoEdge(projectFolder, variant.path, edge, cellW, cellH)
          ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), cellW, cellH), x, variantY)
          status = 'decoded'
        } catch (failure) {
          status = 'unavailable'
          error = failure instanceof Error ? failure.message : String(failure)
        }
      }
      checkCancelled()
      const label = status === 'decoded' ? variant!.name : status === 'unavailable'
        ? `Unavailable: ${variant!.name}` : status === 'missing-selection' ? 'Selected variant missing' : 'No variant selected'
      ctx.fillText(label, x + 12, variantY + cellH + 28, cellW - 24)
      edges.push({ shotId: shot.id, shot: shot.name, edge, status, variantId: shot.activeVariantId ?? null, variant, error })
    }
    cuts.push({ fromShotId: shots[i - 1]!.id, toShotId: shots[i]!.id, notes: shots[i]!.spliceNotes ?? '', edges })
  }
  const blob = await new Promise<Blob | null>(resolve => sheet.toBlob(resolve, 'image/jpeg', 0.93))
  if (!blob) throw new Error('Variant review sheet encoding failed.')
  await window.blockout.exportWriteFile(`${root}/${VARIANT_REVIEW_SHEET}`, await blob.arrayBuffer())
  await window.blockout.exportWriteFile(`${root}/${VARIANT_REVIEW_NOTES}`, JSON.stringify({ sheet: VARIANT_REVIEW_SHEET, cuts }, null, 2))
}
