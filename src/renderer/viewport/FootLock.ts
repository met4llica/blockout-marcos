import * as THREE from 'three'
import { footContact, solveTwoBoneIK } from '@engine/foot-lock'

type Leg = { hip: THREE.Bone; knee: THREE.Bone; foot: THREE.Bone }
const point = (bone: THREE.Bone) => bone.getWorldPosition(new THREE.Vector3())

/** Samples absolute times so scrubbing, warm-up renders and exports share the same contacts. */
export class FootLock {
  private readonly legs: Leg[] = []
  private undo: (() => void) | undefined

  constructor(model: THREE.Object3D) {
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
    const targets = new Map<Leg, THREE.Vector3>()
    let pending = [...this.legs]
    // Walk back only through the current stance. No mutable history or frame-order cache.
    for (let i = tick; i >= 0 && pending.length; i--) {
      sample((i + 1) * dt)
      const next = pending.map(leg => point(leg.foot))
      sample(i * dt)
      pending = pending.filter((leg, index) => {
        const current = point(leg.foot)
        if (!footContact(current, next[index]!, dt)) return false
        targets.set(leg, current)
        return true
      })
    }
    sample(time)
    const saved = this.legs.map(leg => ({ leg, hip: leg.hip.quaternion.clone(), knee: leg.knee.quaternion.clone(), foot: leg.foot.quaternion.clone() }))
    this.undo = () => { for (const s of saved) { s.leg.hip.quaternion.copy(s.hip); s.leg.knee.quaternion.copy(s.knee); s.leg.foot.quaternion.copy(s.foot) } }
    for (const leg of this.legs) {
      const target = targets.get(leg)
      if (!target) continue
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
