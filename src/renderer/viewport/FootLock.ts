import * as THREE from 'three'
import { animationFootContact, footReleaseWeight, solveTwoBoneIK } from '@engine/foot-lock'

type Leg = { hip: THREE.Bone; knee: THREE.Bone; foot: THREE.Bone }
const point = (bone: THREE.Bone) => bone.getWorldPosition(new THREE.Vector3())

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

  get available(): boolean { return this.legs.length > 0 }

  restore(): void { this.undo?.(); this.undo = undefined }

  apply(time: number, sample: (time: number) => void): void {
    this.restore()
    if (!this.available || time < 0) { sample(time); return }
    const dt = 1 / 60, tick = Math.floor(time / dt)
    const contacts = this.legs.map(() => ({ planted: false, released: -Infinity, target: new THREE.Vector3() }))
    // Replay a fixed clock from the shot origin: hysteresis never depends on render order.
    for (let i = 0; i <= tick; i++) {
      sample(i * dt)
      const positions = this.legs.map(leg => point(leg.foot))
      const scale = this.model.getWorldScale(new THREE.Vector3()).y
      const heights = positions.map(p => this.model.worldToLocal(p.clone()).y * scale)
      const lowest = Math.min(...heights)
      contacts.forEach((contact, index) => {
        const planted = animationFootContact(heights[index]!, lowest, contact.planted)
        if (planted && !contact.planted) contact.target.copy(positions[index]!)
        if (!planted && contact.planted) contact.released = i * dt
        contact.planted = planted
      })
    }
    sample(time)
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
