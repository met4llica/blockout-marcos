import * as THREE from 'three'
import { animationFootContact, footReleaseWeight, isSpinningInPlace, solveTwoBoneIK } from '@engine/foot-lock'

type Leg = { hip: THREE.Bone; knee: THREE.Bone; foot: THREE.Bone }
export interface FootSampleResult { attached?: boolean }
export interface FootApplyOptions { clipFloor?: number }

const point = (bone: THREE.Bone) => bone.getWorldPosition(new THREE.Vector3())
const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b))
const worldYaw = (obj: THREE.Object3D): number => {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(obj.getWorldQuaternion(new THREE.Quaternion()))
  return Math.atan2(-forward.x, -forward.z)
}
const findEntityRoot = (obj: THREE.Object3D): THREE.Object3D => {
  let cur = obj
  while (cur.parent && !(cur.parent instanceof THREE.Scene)) cur = cur.parent
  return cur
}

/** Samples absolute times so scrubbing, warm-up renders and exports share the same contacts. */
export class FootLock {
  private readonly legs: Leg[] = []
  private undo: (() => void) | undefined

  constructor(private readonly model: THREE.Object3D) {
    const bones: THREE.Bone[] = []
    model.traverse(node => { if (node instanceof THREE.Bone) bones.push(node) })
    for (const side of [/left|izq|(?:^|[_.-])l(?:$|[_.-])|(?:foot|ankle|toe)l$/i, /right|der|(?:^|[_.-])r(?:$|[_.-])|(?:foot|ankle|toe)r$/i]) {
      const candidates = bones.filter(b => /foot|ankle|toe/i.test(b.name) && side.test(b.name))
      let foot = candidates.find(b => /foot|ankle/i.test(b.name)) ?? candidates[0]
      // Toe markers belong to the ankle chain, not a thigh-to-toe chain.
      if (foot && /toe/i.test(foot.name) && foot.parent instanceof THREE.Bone && /foot|ankle/i.test(foot.parent.name)) foot = foot.parent
      const knee = foot?.parent, hip = knee?.parent
      if (foot && knee instanceof THREE.Bone && hip instanceof THREE.Bone) this.legs.push({ hip, knee, foot })
    }
  }

  get available(): boolean { return this.legs.length >= 2 }

  /** Current vertical foot heights above the entity origin in world metres. */
  footHeights(): number[] {
    const baseY = (this.model.parent ?? this.model).getWorldPosition(new THREE.Vector3()).y
    return this.legs.map(leg => point(leg.foot).y - baseY)
  }

  private legLength(): number {
    if (this.legs.length === 0) return 0
    let sum = 0
    for (const leg of this.legs) {
      const h = point(leg.hip), k = point(leg.knee), f = point(leg.foot)
      sum += h.distanceTo(k) + k.distanceTo(f)
    }
    return sum / this.legs.length
  }

  restore(): void { this.undo?.(); this.undo = undefined }

  apply(time: number, sample: (time: number) => FootSampleResult | void, opts?: FootApplyOptions): void {
    this.restore()
    if (!this.available || time < 0) { sample(time); return }
    const dt = 1 / 60, tick = Math.floor(time / dt)
    const entityRoot = findEntityRoot(this.model)
    const contacts = this.legs.map(() => ({ planted: false, released: -Infinity, target: new THREE.Vector3() }))

    // Measure initial motion over [0, dt] so an idle spin starting at t=0 never plants on tick 0.
    sample(dt)
    const pos1 = entityRoot.getWorldPosition(new THREE.Vector3())
    const yaw1 = worldYaw(entityRoot)

    let prevPos: THREE.Vector3 | null = null
    let prevYaw = 0
    // Replay a fixed clock from the shot origin: hysteresis never depends on render order.
    for (let i = 0; i <= tick; i++) {
      const state = sample(i * dt)
      const rootPos = entityRoot.getWorldPosition(new THREE.Vector3())
      const rootYaw = worldYaw(entityRoot)
      const linearSpeed = prevPos
        ? Math.hypot(rootPos.x - prevPos.x, rootPos.z - prevPos.z) / dt
        : Math.hypot(pos1.x - rootPos.x, pos1.z - rootPos.z) / dt
      const angularSpeed = prevPos
        ? angleDiff(rootYaw, prevYaw) / dt
        : angleDiff(yaw1, rootYaw) / dt
      prevPos = rootPos
      prevYaw = rootYaw

      const attached = Boolean(state?.attached)
      if (attached) {
        for (const contact of contacts) {
          contact.planted = false
          contact.released = -Infinity
        }
        continue
      }
      if (isSpinningInPlace(linearSpeed, angularSpeed)) {
        for (const contact of contacts) {
          if (contact.planted) contact.released = i * dt
          contact.planted = false
        }
        continue
      }

      const positions = this.legs.map(leg => point(leg.foot))
      const baseY = (this.model.parent ?? this.model).getWorldPosition(new THREE.Vector3()).y
      const heights = positions.map(p => p.y - baseY)
      const lowest = Math.min(...heights)
      const floor = opts?.clipFloor ?? lowest
      const maxGroundHeight = Math.max(0.05, this.legLength() * 0.25)
      contacts.forEach((contact, index) => {
        const planted = animationFootContact(heights[index]!, lowest, contact.planted, floor, maxGroundHeight)
        if (planted && !contact.planted) contact.target.copy(positions[index]!)
        if (!planted && contact.planted) contact.released = i * dt
        contact.planted = planted
      })
    }
    const now = sample(time)
    if (now?.attached) return
    const saved = this.legs.map(leg => ({ leg, hip: leg.hip.quaternion.clone(), knee: leg.knee.quaternion.clone(), foot: leg.foot.quaternion.clone() }))
    this.undo = () => { for (const s of saved) { s.leg.hip.quaternion.copy(s.hip); s.leg.knee.quaternion.copy(s.knee); s.leg.foot.quaternion.copy(s.foot) } }
    for (const [index, leg] of this.legs.entries()) {
      const contact = contacts[index]!
      const weight = contact.planted ? 1 : footReleaseWeight(time - contact.released)
      if (weight <= 0) continue
      const target = point(leg.foot).lerp(contact.target, weight)
      const orientation = leg.foot.getWorldQuaternion(new THREE.Quaternion())
      const solution = solveTwoBoneIK(point(leg.hip), point(leg.knee), point(leg.foot), target)
      this.aim(leg.hip, leg.knee, new THREE.Vector3(solution.knee.x, solution.knee.y, solution.knee.z))
      this.aim(leg.knee, leg.foot, new THREE.Vector3(solution.foot.x, solution.foot.y, solution.foot.z))
      const parent = leg.foot.parent!.getWorldQuaternion(new THREE.Quaternion())
      leg.foot.quaternion.copy(parent.invert().multiply(orientation))
    }
  }

  private aim(bone: THREE.Bone, child: THREE.Bone, target: THREE.Vector3): void {
    const origin = point(bone)
    const rotation = new THREE.Quaternion().setFromUnitVectors(point(child).sub(origin).normalize(), target.sub(origin).normalize())
    const world = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(rotation)
    const parent = bone.parent!.getWorldQuaternion(new THREE.Quaternion())
    bone.quaternion.copy(parent.invert().multiply(world))
  }
}
