/** One skinned triangle with two clips and an embedded buffer. */
export function animatedModelFixture() {
  const binary = Buffer.alloc(128)
  new Float32Array(binary.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
  for (const offset of [48, 64, 80]) binary.writeFloatLE(1, offset)
  binary.writeFloatLE(2, 100)
  binary.writeFloatLE(2, 116)
  binary.writeFloatLE(4, 120)
  const document = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'Body', mesh: 0, skin: 0 }, { name: 'Hips' }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [[0, 36], [36, 12], [48, 48], [96, 8], [104, 24]].map(([byteOffset, byteLength]) => ({
      buffer: 0, byteOffset, byteLength
    })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [2] },
      { bufferView: 4, componentType: 5126, count: 2, type: 'VEC3' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    skins: [{ joints: [1] }],
    animations: ['Stride', 'Hold'].map((name, index) => ({
        name,
        samplers: [{ input: 3, output: 4, interpolation: index === 0 ? 'LINEAR' : 'STEP' }],
        channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }]
    }))
  }
  const text = JSON.stringify(document)
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, ' '))
  const glb = Buffer.alloc(28 + json.length + binary.length)
  glb.write('glTF')
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(json.length, 12)
  glb.write('JSON', 16)
  json.copy(glb, 20)
  const binHeader = 20 + json.length
  glb.writeUInt32LE(binary.length, binHeader)
  glb.write('BIN\0', binHeader + 4)
  binary.copy(glb, binHeader + 8)
  return { glb, document, binary }
}
