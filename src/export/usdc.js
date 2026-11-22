/**
 * Minimal binary USD (.usdc, crate version 0.8.0) writer for static meshes and materials.
 * It has no dependencies and works in browsers, workers and Node.js.
 *
 * File layout: an 88-byte header, the out-of-line values, six structural sections, then a table of
 * contents. Integer columns are delta coded. Compressed blocks hold literal-only LZ4, which every
 * LZ4 decoder accepts. All numbers are little-endian, like typed arrays on supported platforms.
 *
 * A layer is a plain object:
 *   { defaultPrim, doc, metersPerUnit, upAxis, prims: [prim] }
 *   prim:         { name, typeName, kind?, apiSchemas?, properties?: [property], children?: [prim] }
 *   attribute:    { name, typeName, value?, uniform?, interpolation?, colorSpace?, connect? }
 *   relationship: { name, target }
 * Array values are typed arrays. `connect` and `target` are paths of specs in the same layer.
 */

const VERSION = [0, 8, 0];
const HEADER_SIZE = 88;
const SECTION_NAME_SIZE = 16;
/** Largest input of one LZ4 block. */
const MAX_LZ4_INPUT = 0x7e000000;
/** Readers expect shorter integer arrays to be uncompressed. */
const MIN_COMPRESSED_ARRAY = 16;

/** High-word flags of a 64-bit value representation. */
const IS_ARRAY = 0x80000000;
const IS_INLINED = 0x40000000;
const IS_COMPRESSED = 0x20000000;

/** Crate value type codes. */
const TYPE = {
  bool: 1,
  int: 3,
  float: 8,
  double: 9,
  string: 10,
  token: 11,
  asset: 12,
  vec2f: 20,
  vec3f: 24,
  tokenListOp: 32,
  pathListOp: 34,
  tokenVector: 41,
  specifier: 42,
  variability: 44,
};
const SPEC = { attribute: 1, prim: 6, pseudoRoot: 7, relationship: 8 };
const SPECIFIER_DEF = 0;
const VARYING = 0;
const UNIFORM = 1;
const LIST_EXPLICIT = 0x03;
const LIST_PREPENDED = 0x20;

const ARRAY_TYPES = {
  'int[]': { code: TYPE.int, ArrayType: Int32Array, components: 1 },
  'float3[]': { code: TYPE.vec3f, ArrayType: Float32Array, components: 3 },
  'point3f[]': { code: TYPE.vec3f, ArrayType: Float32Array, components: 3 },
  'normal3f[]': { code: TYPE.vec3f, ArrayType: Float32Array, components: 3 },
  'texCoord2f[]': { code: TYPE.vec2f, ArrayType: Float32Array, components: 2 },
};

const asBytes = array => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

function setU64(view, at, value) {
  view.setUint32(at, value >>> 0, true);
  view.setUint32(at + 4, Math.floor(value / 0x100000000), true);
}

/** Size of `length` bytes stored as a one-chunk, literal-only LZ4 block. */
function compressedSize(length) {
  if (length > MAX_LZ4_INPUT) throw new Error('An array is too large for a .usdc file.');
  return 2 + (length >= 15 ? Math.floor((length - 15) / 255) + 1 : 0) + length;
}

/** Writes the block header and returns the offset of the literals. */
function writeBlockHeader(out, at, length) {
  let p = at;
  out[p++] = 0; // A chunk count of zero means one whole block.
  out[p++] = Math.min(length, 15) << 4;
  if (length >= 15) {
    const rest = length - 15;
    const full = Math.floor(rest / 255);
    out.fill(255, p, p + full);
    p += full;
    out[p++] = rest % 255;
  }
  return p;
}

/**
 * Plans the integer coding of `values`: a common delta, then one 2-bit code per value, then the
 * other deltas in 1, 2 or 4 bytes. The common delta is the most frequent one that fits in a byte.
 */
function planInts(values) {
  const histogram = new Float64Array(256);
  let shorts = 0;
  let longs = 0;
  let prev = 0;
  for (let i = 0; i < values.length; i++) {
    const delta = (values[i] - prev) | 0;
    prev = values[i];
    if (delta >= -128 && delta < 128) histogram[delta + 128]++;
    else if (delta >= -32768 && delta < 32768) shorts++;
    else longs++;
  }
  let best = 128;
  let bytes = 0;
  for (let i = 0; i < 256; i++) {
    bytes += histogram[i];
    if (histogram[i] > histogram[best]) best = i;
  }
  const length = 4 + Math.ceil(values.length / 4) + bytes - histogram[best] + shorts * 2 + longs * 4;
  return { values, common: best - 128, length, size: compressedSize(length) };
}

function writeInts(out, view, at, { values, common, length }) {
  const start = writeBlockHeader(out, at, length);
  view.setInt32(start, common, true);
  const codes = start + 4;
  let p = codes + Math.ceil(values.length / 4);
  let prev = 0;
  for (let i = 0; i < values.length; i++) {
    const delta = (values[i] - prev) | 0;
    prev = values[i];
    if (delta === common) continue;
    let code;
    if (delta >= -128 && delta < 128) {
      code = 1;
      out[p++] = delta;
    } else if (delta >= -32768 && delta < 32768) {
      code = 2;
      out[p++] = delta;
      out[p++] = delta >> 8;
    } else {
      code = 3;
      out[p++] = delta;
      out[p++] = delta >> 8;
      out[p++] = delta >> 16;
      out[p++] = delta >> 24;
    }
    out[codes + (i >>> 2)] |= code << ((i & 3) * 2);
  }
}

/** Assigns file offsets to blocks, so that the whole file is written into one allocation. */
class FileLayout {
  constructor() {
    this.size = HEADER_SIZE;
    this.blocks = [];
  }

  /** Reserves `size` bytes for `write(out, view, offset)` and returns their offset. */
  add(size, write, align = 1) {
    const offset = Math.ceil(this.size / align) * align;
    this.blocks.push({ offset, write });
    this.size = offset + size;
    return offset;
  }

  build() {
    const out = new Uint8Array(this.size);
    const view = new DataView(out.buffer);
    for (const { offset, write } of this.blocks) write(out, view, offset);
    return { out, view };
  }
}

/** Interns tokens and strings and turns values into 64-bit representations. */
class ValueEncoder {
  constructor(layout) {
    this.layout = layout;
    // Token 0 is never a property name, whose index is stored negated.
    this.tokens = [''];
    this.tokenIndices = new Map([['', 0]]);
    this.strings = [];
  }

  tokenIndex(text) {
    if (!this.tokenIndices.has(text)) {
      if (text.includes('\0')) throw new Error('USD tokens cannot contain a null character.');
      this.tokenIndices.set(text, this.tokens.length);
      this.tokens.push(text);
    }
    return this.tokenIndices.get(text);
  }

  inlined(code, payload) {
    return [payload >>> 0, (IS_INLINED | (code << 16)) >>> 0];
  }

  stored(code, offset, flags = 0) {
    return [offset >>> 0, (flags | (code << 16) | Math.floor(offset / 0x100000000)) >>> 0];
  }

  token(text) {
    return this.inlined(TYPE.token, this.tokenIndex(text));
  }

  string(text) {
    this.strings.push(this.tokenIndex(text));
    return this.inlined(TYPE.string, this.strings.length - 1);
  }

  double(value) {
    return this.stored(TYPE.double, this.layout.add(8, (out, view, at) => view.setFloat64(at, value, true), 8));
  }

  /** Stores a list of token or path indices, after a header byte for list operations. */
  indexList(code, indices, listHeader = null) {
    const head = listHeader === null ? 0 : 1;
    const offset = this.layout.add(head + 8 + indices.length * 4, (out, view, at) => {
      if (head) out[at] = listHeader;
      setU64(view, at + head, indices.length);
      indices.forEach((index, i) => view.setUint32(at + head + 8 + i * 4, index, true));
    });
    return this.stored(code, offset);
  }

  attributeValue(typeName, value, path) {
    switch (typeName) {
      case 'bool': return this.inlined(TYPE.bool, value ? 1 : 0);
      case 'int': return this.inlined(TYPE.int, value);
      case 'float': return this.inlined(TYPE.float, new Uint32Array(Float32Array.of(value).buffer)[0]);
      case 'token': return this.token(value);
      case 'asset': return this.inlined(TYPE.asset, this.tokenIndex(value));
      case 'color3f': {
        const bytes = asBytes(Float32Array.from(value));
        if (bytes.length !== 12) throw new Error(`${path} needs three components.`);
        return this.stored(TYPE.vec3f, this.layout.add(12, (out, view, at) => out.set(bytes, at), 4));
      }
      default: return this.array(typeName, value, path);
    }
  }

  array(typeName, value, path) {
    const type = ARRAY_TYPES[typeName];
    if (!type) throw new Error(`The .usdc writer does not support ${typeName} (${path}).`);
    const { code, ArrayType, components } = type;
    if (!(value instanceof ArrayType) || value.length % components) {
      throw new Error(`${path} must be a ${ArrayType.name} with ${components} components per element.`);
    }
    if (!value.length) return this.stored(code, 0, IS_ARRAY);

    if (code === TYPE.int && value.length >= MIN_COMPRESSED_ARRAY) {
      const plan = planInts(value);
      const offset = this.layout.add(16 + plan.size, (out, view, at) => {
        setU64(view, at, value.length);
        setU64(view, at + 8, plan.size);
        writeInts(out, view, at + 16, plan);
      }, 8);
      return this.stored(code, offset, IS_ARRAY | IS_COMPRESSED);
    }
    const offset = this.layout.add(8 + value.byteLength, (out, view, at) => {
      setU64(view, at, value.length / components);
      out.set(asBytes(value), at + 8);
    }, 8);
    return this.stored(code, offset, IS_ARRAY);
  }
}

/** Lists every spec depth first, so a node's first child follows it directly. */
function listSpecs(layer) {
  const root = { path: '/', type: SPEC.pseudoRoot, source: layer, children: [] };
  const nodes = [];
  const byPath = new Map();
  const add = (node) => {
    if (byPath.has(node.path)) throw new Error(`Duplicate USD path ${node.path}.`);
    node.index = nodes.length;
    nodes.push(node);
    byPath.set(node.path, node);
  };
  const addPrim = (source, parent) => {
    const path = `${parent.path === '/' ? '' : parent.path}/${source.name}`;
    const node = { path, type: SPEC.prim, source, children: [] };
    parent.children.push(node);
    add(node);
    for (const property of source.properties ?? []) {
      const child = {
        path: `${path}.${property.name}`,
        type: property.target === undefined ? SPEC.attribute : SPEC.relationship,
        source: property,
        children: [],
      };
      node.children.push(child);
      add(child);
    }
    for (const child of source.children ?? []) addPrim(child, node);
  };
  add(root);
  for (const prim of layer.prims ?? []) addPrim(prim, root);
  return { nodes, byPath };
}

/** Returns the `[name, representation]` fields of one spec. */
function specFields(node, encoder, byPath) {
  const { source, type, path } = node;
  const fields = [];
  const set = (name, rep) => fields.push([name, rep]);
  const names = list => encoder.indexList(TYPE.tokenVector, list.map(item => encoder.tokenIndex(item.name)));
  const pathList = (target) => {
    const found = byPath.get(target);
    if (!found) throw new Error(`${path} points at ${target}, which is not in the layer.`);
    return encoder.indexList(TYPE.pathListOp, [found.index], LIST_EXPLICIT);
  };

  if (type === SPEC.pseudoRoot) {
    if (source.defaultPrim) set('defaultPrim', encoder.token(source.defaultPrim));
    if (source.doc) set('documentation', encoder.string(source.doc));
    if (source.metersPerUnit !== undefined) set('metersPerUnit', encoder.double(source.metersPerUnit));
    if (source.upAxis) set('upAxis', encoder.token(source.upAxis));
    if (source.prims?.length) set('primChildren', names(source.prims));
  } else if (type === SPEC.prim) {
    set('specifier', encoder.inlined(TYPE.specifier, SPECIFIER_DEF));
    if (source.typeName) set('typeName', encoder.token(source.typeName));
    if (source.kind) set('kind', encoder.token(source.kind));
    if (source.apiSchemas?.length) {
      const indices = source.apiSchemas.map(schema => encoder.tokenIndex(schema));
      set('apiSchemas', encoder.indexList(TYPE.tokenListOp, indices, LIST_PREPENDED));
    }
    if (source.children?.length) set('primChildren', names(source.children));
    if (source.properties?.length) set('properties', names(source.properties));
  } else if (type === SPEC.relationship) {
    set('variability', encoder.inlined(TYPE.variability, UNIFORM));
    set('targetPaths', pathList(source.target));
  } else {
    set('custom', encoder.inlined(TYPE.bool, 0));
    set('typeName', encoder.token(source.typeName));
    set('variability', encoder.inlined(TYPE.variability, source.uniform ? UNIFORM : VARYING));
    if (source.value !== undefined) set('default', encoder.attributeValue(source.typeName, source.value, path));
    if (source.interpolation) set('interpolation', encoder.token(source.interpolation));
    if (source.colorSpace) set('colorSpace', encoder.token(source.colorSpace));
    if (source.connect) set('connectionPaths', pathList(source.connect));
  }
  return fields;
}

function addTokensSection(layout, tokens) {
  const text = new TextEncoder().encode(`${tokens.join('\0')}\0`);
  const size = compressedSize(text.length);
  layout.add(24 + size, (out, view, at) => {
    setU64(view, at, tokens.length);
    setU64(view, at + 8, text.length);
    setU64(view, at + 16, size);
    out.set(text, writeBlockHeader(out, at + 24, text.length));
  });
}

function addCount(layout, count) {
  layout.add(8, (out, view, at) => setU64(view, at, count));
}

/** Adds a size-prefixed column of coded integers. */
function addColumn(layout, values) {
  const plan = planInts(values);
  layout.add(8 + plan.size, (out, view, at) => {
    setU64(view, at, plan.size);
    writeInts(out, view, at + 8, plan);
  });
}

/** Serializes a layer (see the top of this file) to .usdc bytes. */
export function writeUsdc(layer) {
  const layout = new FileLayout();
  const encoder = new ValueEncoder(layout);
  const { nodes, byPath } = listSpecs(layer);

  const fieldTokens = [];
  const fieldReps = [];
  const fieldSets = [];
  const specPaths = new Int32Array(nodes.length);
  const specSets = new Int32Array(nodes.length);
  const specTypes = new Int32Array(nodes.length);
  const pathTokens = new Int32Array(nodes.length);
  const pathJumps = new Int32Array(nodes.length);

  for (const node of nodes) {
    const { index, children, source, type } = node;
    specPaths[index] = index;
    specSets[index] = fieldSets.length;
    specTypes[index] = type;
    for (const [name, rep] of specFields(node, encoder, byPath)) {
      fieldSets.push(fieldTokens.length);
      fieldTokens.push(encoder.tokenIndex(name));
      fieldReps.push(...rep);
    }
    fieldSets.push(-1);

    if (type !== SPEC.pseudoRoot) {
      const token = encoder.tokenIndex(source.name);
      pathTokens[index] = type === SPEC.prim ? token : -token;
    }
    // A jump is -2 for a lone leaf, -1 for only a child, 0 for only a sibling, else the sibling distance.
    const jump = children.length ? -1 : -2;
    pathJumps[index] = node.sibling === undefined ? jump : (children.length ? node.sibling - index : 0);
    for (let i = 0; i + 1 < children.length; i++) children[i].sibling = children[i + 1].index;
  }

  const sections = [];
  const addSection = (name, addBlocks) => {
    const start = layout.size;
    addBlocks();
    sections.push({ name, start, size: layout.size - start });
  };

  addSection('TOKENS', () => addTokensSection(layout, encoder.tokens));
  addSection('STRINGS', () => {
    addCount(layout, encoder.strings.length);
    const bytes = asBytes(Uint32Array.from(encoder.strings));
    layout.add(bytes.length, (out, view, at) => out.set(bytes, at));
  });
  addSection('FIELDS', () => {
    addCount(layout, fieldTokens.length);
    addColumn(layout, Int32Array.from(fieldTokens));
    const bytes = asBytes(Uint32Array.from(fieldReps));
    const size = compressedSize(bytes.length);
    layout.add(8 + size, (out, view, at) => {
      setU64(view, at, size);
      out.set(bytes, writeBlockHeader(out, at + 8, bytes.length));
    });
  });
  addSection('FIELDSETS', () => {
    addCount(layout, fieldSets.length);
    addColumn(layout, Int32Array.from(fieldSets));
  });
  addSection('PATHS', () => {
    addCount(layout, nodes.length);
    addCount(layout, nodes.length);
    addColumn(layout, specPaths);
    addColumn(layout, pathTokens);
    addColumn(layout, pathJumps);
  });
  addSection('SPECS', () => {
    addCount(layout, nodes.length);
    addColumn(layout, specPaths);
    addColumn(layout, specSets);
    addColumn(layout, specTypes);
  });

  const tocOffset = layout.add(8 + sections.length * (SECTION_NAME_SIZE + 16), (out, view, at) => {
    setU64(view, at, sections.length);
    let p = at + 8;
    for (const { name, start, size } of sections) {
      for (let i = 0; i < name.length; i++) out[p + i] = name.charCodeAt(i);
      setU64(view, p + SECTION_NAME_SIZE, start);
      setU64(view, p + SECTION_NAME_SIZE + 8, size);
      p += SECTION_NAME_SIZE + 16;
    }
  });

  const { out, view } = layout.build();
  for (let i = 0; i < 8; i++) out[i] = 'PXR-USDC'.charCodeAt(i);
  out.set(VERSION, 8);
  setU64(view, 16, tocOffset);
  return out;
}
