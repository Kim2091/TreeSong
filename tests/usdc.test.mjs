import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { TreeSongTree, LOD_PRESETS } from '../src/core/tree.js';
import { writeUsdc } from '../src/export/usdc.js';
import { buildRemixAsset, buildRemixMod } from '../src/export/remix.js';
import { WOOD_GROUP } from '../src/core/exposed-wood.js';

const SPEC_ATTRIBUTE = 1;
const SPEC_PRIM = 6;
const SPEC_PSEUDO_ROOT = 7;
const SPEC_RELATIONSHIP = 8;

/**
 * Reads the subset of the crate format that the writer emits, as a map from spec path to
 * `{ type, fields }`. It checks the layout as it goes, so the tests need no USD install.
 */
function readUsdc(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const u64 = at => Number(view.getBigUint64(at, true));
  const u32s = (at, count) => Array.from({ length: count }, (_, i) => view.getUint32(at + i * 4, true));

  const unpack = (at, size) => {
    assert.equal(bytes[at], 0, 'one compression chunk');
    const marker = bytes[at + 1];
    assert.equal(marker & 15, 0, 'literal-only block');
    let length = marker >>> 4;
    let p = at + 2;
    if (length === 15) {
      let next;
      do {
        next = bytes[p++];
        length += next;
      } while (next === 255);
    }
    assert.equal(p + length, at + size, 'block fills its declared size');
    return bytes.subarray(p, p + length);
  };
  const unpackInts = (at, size, count) => {
    const data = unpack(at, size);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = new Int32Array(count);
    const common = dv.getInt32(0, true);
    let p = 4 + Math.ceil(count / 4);
    let value = 0;
    for (let i = 0; i < count; i++) {
      const code = (data[4 + (i >> 2)] >> ((i & 3) * 2)) & 3;
      let delta = common;
      if (code === 1) delta = dv.getInt8(p);
      else if (code === 2) delta = dv.getInt16(p, true);
      else if (code === 3) delta = dv.getInt32(p, true);
      p += [0, 1, 2, 4][code];
      value = (value + delta) | 0;
      out[i] = value;
    }
    assert.equal(p, data.length, 'all coded bytes used');
    return out;
  };

  assert.equal(decoder.decode(bytes.subarray(0, 8)), 'PXR-USDC');
  assert.deepEqual([...bytes.subarray(8, 16)], [0, 8, 0, 0, 0, 0, 0, 0]);
  assert.ok(bytes.subarray(24, 88).every(b => b === 0), 'reserved header bytes are zero');
  const toc = u64(16);
  const sections = {};
  const sectionCount = u64(toc);
  assert.equal(toc + 8 + sectionCount * 32, bytes.length, 'the table of contents ends the file');
  for (let i = 0; i < sectionCount; i++) {
    const at = toc + 8 + i * 32;
    const name = decoder.decode(bytes.subarray(at, at + 16)).replace(/\0+$/, '');
    sections[name] = { at: u64(at + 16), end: u64(at + 16) + u64(at + 24) };
  }
  assert.deepEqual(Object.keys(sections), ['TOKENS', 'STRINGS', 'FIELDS', 'FIELDSETS', 'PATHS', 'SPECS']);

  let cursor = 0;
  const open = (name) => {
    cursor = sections[name].at + 8;
    return u64(sections[name].at);
  };
  const close = name => assert.equal(cursor, sections[name].end, `${name} size`);
  const column = (count) => {
    const size = u64(cursor);
    const out = unpackInts(cursor + 8, size, count);
    cursor += 8 + size;
    return out;
  };

  const tokenCount = open('TOKENS');
  const tokenText = unpack(cursor + 16, u64(cursor + 8));
  assert.equal(tokenText.length, u64(cursor));
  assert.equal(tokenText[tokenText.length - 1], 0, 'tokens end with a null');
  cursor += 16 + u64(cursor + 8);
  close('TOKENS');
  const tokens = decoder.decode(tokenText.subarray(0, -1)).split('\0');
  assert.equal(tokens.length, tokenCount);

  const stringCount = open('STRINGS');
  const strings = u32s(cursor, stringCount).map(i => tokens[i]);
  cursor += stringCount * 4;
  close('STRINGS');

  const fieldCount = open('FIELDS');
  const fieldNames = column(fieldCount);
  const repBytes = unpack(cursor + 8, u64(cursor));
  const reps = new DataView(repBytes.buffer, repBytes.byteOffset, repBytes.byteLength);
  cursor += 8 + u64(cursor);
  close('FIELDS');

  const setCount = open('FIELDSETS');
  const fieldSets = column(setCount);
  close('FIELDSETS');

  const pathCount = open('PATHS');
  assert.equal(u64(cursor), pathCount);
  cursor += 8;
  const pathIndices = column(pathCount);
  const elements = column(pathCount);
  const jumps = column(pathCount);
  close('PATHS');
  const paths = [];
  const readPaths = (start, firstParent) => {
    let i = start;
    let parent = firstParent;
    for (;;) {
      let path = '/';
      if (parent !== null) {
        const element = elements[i];
        assert.notEqual(element, 0, 'only the root has the empty token');
        const base = parent === '/' ? '' : parent;
        path = element < 0 ? `${parent}.${tokens[-element]}` : `${base}/${tokens[element]}`;
      }
      paths[pathIndices[i]] = path;
      const jump = jumps[i];
      if (jump === -2) return;
      if (jump > 0) readPaths(i + jump, parent);
      if (jump !== 0) parent = path;
      i++;
    }
  };
  readPaths(0, null);

  const readValue = (field) => {
    const low = reps.getUint32(field * 8, true);
    const high = reps.getUint32(field * 8 + 4, true);
    const type = (high >>> 16) & 0xff;
    const at = low + (high & 0xffff) * 2 ** 32;
    if (high & 0x80000000) {
      const ArrayType = type === 3 ? Int32Array : Float32Array;
      const components = { 3: 1, 20: 2, 24: 3 }[type];
      assert.ok(components, `array type ${type}`);
      if (!at) return new ArrayType(0);
      assert.equal(at % 8, 0, 'arrays are aligned');
      const count = u64(at);
      if (high & 0x20000000) {
        assert.ok(type === 3 && count >= 16, 'only longer int arrays are compressed');
        return unpackInts(at + 16, u64(at + 8), count);
      }
      return new ArrayType(bytes.slice(at + 8, at + 8 + count * components * 4).buffer);
    }
    if (high & 0x40000000) {
      switch (type) {
        case 1: return low === 1;
        case 3: return low | 0;
        case 8: return new Float32Array(Uint32Array.of(low).buffer)[0];
        case 10: return strings[low];
        case 11: case 12: return tokens[low];
        case 42: case 44: return low;
        default: assert.fail(`inlined type ${type}`);
      }
    }
    switch (type) {
      case 9: return view.getFloat64(at, true);
      case 24: return [0, 4, 8].map(o => view.getFloat32(at + o, true));
      case 32:
        assert.equal(bytes[at], 0x20, 'prepended token list');
        return u32s(at + 9, u64(at + 1)).map(i => tokens[i]);
      case 34:
        assert.equal(bytes[at], 0x03, 'explicit path list');
        return u32s(at + 9, u64(at + 1)).map(i => paths[i]);
      case 41: return u32s(at + 8, u64(at)).map(i => tokens[i]);
      default: assert.fail(`stored type ${type}`);
    }
  };

  const specCount = open('SPECS');
  const specPaths = column(specCount);
  const specSets = column(specCount);
  const specTypes = column(specCount);
  close('SPECS');
  const specs = new Map();
  for (let i = 0; i < specCount; i++) {
    const fields = {};
    for (let j = specSets[i]; fieldSets[j] !== -1; j++) fields[tokens[fieldNames[fieldSets[j]]]] = readValue(fieldSets[j]);
    specs.set(paths[specPaths[i]], { type: specTypes[i], fields });
  }
  assert.equal(specs.size, specCount, 'every spec has its own path');
  return specs;
}

/** Asserts that a parsed file holds exactly the specs, fields and values of `layer`. */
function assertLayer(specs, layer) {
  const expected = new Map();
  const expectPrim = (prim, parent) => {
    const path = `${parent}/${prim.name}`;
    const fields = { specifier: 0 };
    if (prim.typeName) fields.typeName = prim.typeName;
    if (prim.kind) fields.kind = prim.kind;
    if (prim.apiSchemas) fields.apiSchemas = prim.apiSchemas;
    if (prim.children?.length) fields.primChildren = prim.children.map(p => p.name);
    if (prim.properties?.length) fields.properties = prim.properties.map(p => p.name);
    expected.set(path, { type: SPEC_PRIM, fields });
    for (const p of prim.properties ?? []) {
      if (p.target) {
        expected.set(`${path}.${p.name}`, { type: SPEC_RELATIONSHIP, fields: { variability: 1, targetPaths: [p.target] } });
        continue;
      }
      const attribute = { custom: false, typeName: p.typeName, variability: p.uniform ? 1 : 0 };
      if (p.value !== undefined) {
        if (p.typeName === 'float') attribute.default = Math.fround(p.value);
        else if (p.typeName === 'color3f') attribute.default = p.value.map(Math.fround);
        else attribute.default = p.value;
      }
      if (p.interpolation) attribute.interpolation = p.interpolation;
      if (p.colorSpace) attribute.colorSpace = p.colorSpace;
      if (p.connect) attribute.connectionPaths = [p.connect];
      expected.set(`${path}.${p.name}`, { type: SPEC_ATTRIBUTE, fields: attribute });
    }
    for (const child of prim.children ?? []) expectPrim(child, path);
  };
  const root = {};
  if (layer.defaultPrim) root.defaultPrim = layer.defaultPrim;
  if (layer.doc) root.documentation = layer.doc;
  if (layer.metersPerUnit !== undefined) root.metersPerUnit = layer.metersPerUnit;
  if (layer.upAxis) root.upAxis = layer.upAxis;
  if (layer.prims?.length) root.primChildren = layer.prims.map(p => p.name);
  expected.set('/', { type: SPEC_PSEUDO_ROOT, fields: root });
  for (const prim of layer.prims ?? []) expectPrim(prim, '');

  assert.deepEqual([...specs.keys()].sort(), [...expected.keys()].sort());
  for (const [path, spec] of expected) {
    const actual = specs.get(path);
    assert.equal(actual.type, spec.type, path);
    assert.deepEqual(Object.keys(actual.fields).sort(), Object.keys(spec.fields).sort(), path);
    for (const [name, value] of Object.entries(spec.fields)) {
      const got = actual.fields[name];
      if (ArrayBuffer.isView(value)) {
        assert.equal(got.constructor, value.constructor, `${path} ${name}`);
        const bytesOf = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
        assert.ok(bytesOf(got).equals(bytesOf(value)), `${path} ${name} differs`);
      } else {
        assert.deepEqual(got, value, `${path} ${name}`);
      }
    }
  }
}

test('usdc: a Remix asset round-trips every spec, field and value', () => {
  const tree = new TreeSongTree('silver_birch');
  const geometries = tree.buildGeometries(LOD_PRESETS.lod1);
  for (const [upAxis, metersPerUnit] of [['Y', 1], ['Z', 0.0254]]) {
    const layer = buildRemixAsset(tree, geometries, { upAxis, metersPerUnit });
    const bytes = writeUsdc(layer);
    assertLayer(readUsdc(bytes), layer);
    assert.deepEqual(writeUsdc(layer), bytes, 'output is deterministic');
  }
  geometries.wood.dispose();
  geometries.foliage.dispose();
  tree.dispose();
});

test('usdc: exposed wood round-trips as a compact mesh with its own material', () => {
  const tree = new TreeSongTree('white_oak');
  const { wood, foliage } = tree.buildGeometries(LOD_PRESETS.lod2);
  const third = Math.floor(wood.index.count / 9) * 3;
  wood.clearGroups();
  wood.addGroup(0, wood.index.count - third, WOOD_GROUP.bark);
  wood.addGroup(wood.index.count - third, third, WOOD_GROUP.exposed);
  for (const upAxis of ['Y', 'Z']) {
    const layer = buildRemixAsset(tree, { wood, foliage }, { upAxis });
    const specs = readUsdc(writeUsdc(layer));
    assertLayer(specs, layer);
    const mesh = name => specs.get(`/TreeSongTree/ExposedWood.${name}`).fields;
    assert.equal(mesh('faceVertexIndices').default.length, third);
    assert.ok(mesh('points').default.length < wood.attributes.position.array.length);
    assert.deepEqual(mesh('material:binding').targetPaths, ['/TreeSongTree/Looks/ExposedWood']);
  }
  wood.dispose();
  foliage.dispose();
  tree.dispose();
});

test('usdc: integer coding and block lengths hold at their edges', () => {
  const int = 2147483647;
  const properties = [
    { name: 'extremes', typeName: 'int[]', value: Int32Array.of(int, -int - 1, 0, 127, -1, -129, 32639, -129, 32640, -int, int, 0, 128, -128, 32767, -32768, 5) },
    { name: 'empty', typeName: 'int[]', value: new Int32Array(0) },
    { name: 'noPoints', typeName: 'point3f[]', value: new Float32Array(0) },
  ];
  // These lengths cross the compression threshold and the LZ4 literal length steps.
  for (const length of [1, 15, 16, 17, 43, 44, 45, 1000, 1063, 1064, 1065, 4097]) {
    properties.push(
      { name: `same${length}`, typeName: 'int[]', value: new Int32Array(length).fill(3) },
      { name: `steps${length}`, typeName: 'int[]', value: Int32Array.from({ length }, (_, i) => i) },
      { name: `mixed${length}`, typeName: 'int[]', value: Int32Array.from({ length }, (_, i) => Math.imul(i * i + 1, 0x9e3779b1) >> (i % 31)) },
    );
  }
  const layer = {
    defaultPrim: 'A',
    doc: 'Écorce "quoted" 🌳',
    metersPerUnit: 1 / 3,
    upAxis: 'Z',
    prims: [{ name: 'A', children: [{ name: 'Leaf' }, { name: 'B', properties }] }, { name: 'C' }],
  };
  assertLayer(readUsdc(writeUsdc(layer)), layer);
});

test('usdc: invalid layers are rejected', () => {
  const write = (...properties) => () => writeUsdc({ prims: [{ name: 'A', properties }] });
  assert.throws(write({ name: 'rel', target: '/Missing' }), /not in the layer/);
  assert.throws(write({ name: 'a', typeName: 'token', connect: '/A.missing' }), /not in the layer/);
  assert.throws(write({ name: 'a', typeName: 'int[]', value: [1, 2] }), /Int32Array/);
  assert.throws(write({ name: 'a', typeName: 'point3f[]', value: new Float32Array(4) }), /3 components/);
  assert.throws(write({ name: 'a', typeName: 'half', value: 1 }), /does not support half/);
  assert.throws(write({ name: 'a', typeName: 'token' }, { name: 'a', typeName: 'token' }), /Duplicate/);
});

test('usdc: a million-triangle mesh is coded compactly and keeps 32-bit indices', async () => {
  const side = 708;
  const triangles = (side - 1) * (side - 1) * 2;
  const positions = new Float32Array(side * side * 3);
  const indices = new Uint32Array(triangles * 3);
  for (let y = 0, i = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const v = y * side + x;
      positions[v * 3] = x;
      positions[v * 3 + 1] = y;
      if (x + 1 === side || y + 1 === side) continue;
      for (const corner of [v, v + 1, v + side, v + 1, v + side + 1, v + side]) indices[i++] = corner;
    }
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  mesh.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(positions.length).fill(1), 3));
  mesh.setIndex(new THREE.BufferAttribute(indices, 1));
  const unindexed = new THREE.BufferGeometry();
  unindexed.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  unindexed.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));

  const tree = new TreeSongTree('white_oak');
  const { entries } = await buildRemixMod(tree, {
    textures: { get: async () => Uint8Array.of(0x44, 0x44, 0x53, 0x20) },
    geometries: { wood: mesh, foliage: unindexed },
  });
  const bytes = entries.find(e => e.name.endsWith('.usdc')).data;
  const specs = readUsdc(bytes);
  const stored = specs.get('/TreeSongTree/Wood.faceVertexIndices').fields.default;
  assert.ok(Buffer.from(stored.buffer).equals(Buffer.from(indices.buffer)), 'indices differ');
  assert.equal(specs.get('/TreeSongTree/Wood.faceVertexCounts').fields.default.length, triangles);
  assert.deepEqual([...specs.get('/TreeSongTree/Foliage.faceVertexIndices').fields.default], [0, 1, 2]);
  assert.ok(bytes.length < triangles * 25, `${bytes.length / triangles} bytes per triangle`);
  tree.dispose();
});
