import { describe, expect, it } from 'vitest'
import { facingDescription } from '../../src/engine/cinematography'

// Subject at origin facing +Z (heading = PI); camera placed on a circle around it, aimed at it.
const at = (deg: number) => {
  const a = (deg * Math.PI) / 180
  const position = { x: Math.sin(a) * 3, y: 1.6, z: Math.cos(a) * 3 }
  const pan = Math.atan2(position.x, position.z)
  return { position, pan, tilt: 0 } as never
}
const subject = { position: { x: 0, y: 0, z: 0 }, heading: Math.PI } as never

describe('facingDescription', () => {
  it('names front, three-quarter, profile, rear three-quarter and back views', () => {
    expect(facingDescription(at(0), subject)).toBe('facing the camera')
    expect(facingDescription(at(45), subject)).toMatch(/^in a front three-quarter view, turned toward frame (left|right)$/)
    expect(facingDescription(at(90), subject)).toMatch(/^in profile, facing frame (left|right)$/)
    expect(facingDescription(at(135), subject)).toMatch(/^in a rear three-quarter view/)
    expect(facingDescription(at(180), subject)).toBe('seen from behind')
  })
  it('mirrors the screen side when the camera swings to the other side', () => {
    const left = facingDescription(at(45), subject), right = facingDescription(at(-45), subject)
    expect(left).not.toBe(right)
  })
})
