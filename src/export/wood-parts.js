/**
 * Splits wood geometry into one compact geometry per material for the exporters.
 *
 * Wood is one vertex pool with a group per material (see WOOD_GROUP). Exports store each material
 * as its own mesh, with only the vertices that material uses.
 */
import * as THREE from 'three';
import { WOOD_GROUP } from '../core/exposed-wood.js';

/** Whether wood geometry has any exposed wood triangles. */
export function hasExposedWood(geometry) {
  return geometry.groups.some(group => group.materialIndex === WOOD_GROUP.exposed && group.count > 0);
}

/** Whether a mesh has anything to export. The foliage of a leafless tree has not. */
export function hasTriangles(geometry) {
  return (geometry.index ?? geometry.attributes.position).count > 0;
}

/** Corner indices of a material's groups, which are only copied when there are several. */
function groupCorners(geometry, materialIndex) {
  const { array } = geometry.index;
  const ranges = geometry.groups
    .filter(group => group.materialIndex === materialIndex && group.count > 0)
    .map(({ start, count }) => array.subarray(start, Math.min(geometry.index.count, start + count)));
  if (ranges.length === 1) return ranges[0];
  const out = new array.constructor(ranges.reduce((total, range) => total + range.length, 0));
  let at = 0;
  for (const range of ranges) {
    out.set(range, at);
    at += range.length;
  }
  return out;
}

/** A geometry of just the vertices used by `corners`, in their original order. */
function compactPart(geometry, corners) {
  const vertexCount = geometry.attributes.position.count;
  const kept = new Uint8Array(vertexCount);
  for (let i = 0; i < corners.length; i++) kept[corners[i]] = 1;
  const remap = new Uint32Array(vertexCount);
  let first = vertexCount;
  let last = 0;
  let used = 0;
  for (let v = 0; v < vertexCount; v++) {
    if (!kept[v]) continue;
    if (!used) first = v;
    last = v + 1;
    remap[v] = used++;
  }
  // A contiguous vertex range is shared with the source rather than copied.
  const contiguous = used > 0 && used === last - first;

  const part = new THREE.BufferGeometry();
  for (const [name, source] of Object.entries(geometry.attributes)) {
    const { array, itemSize, normalized } = source;
    let out;
    if (contiguous) {
      out = array.subarray(first * itemSize, last * itemSize);
    } else {
      out = new array.constructor(used * itemSize);
      for (let v = first; v < last; v++) {
        if (!kept[v]) continue;
        const target = remap[v] * itemSize;
        const from = v * itemSize;
        for (let c = 0; c < itemSize; c++) out[target + c] = array[from + c];
      }
    }
    part.setAttribute(name, new THREE.BufferAttribute(out, itemSize, normalized));
  }

  let indices = corners;
  if (!contiguous || first > 0) {
    indices = used > 65535 ? new Uint32Array(corners.length) : new Uint16Array(corners.length);
    for (let i = 0; i < corners.length; i++) indices[i] = remap[corners[i]];
  }
  part.setIndex(new THREE.BufferAttribute(indices, 1));
  return part;
}

/**
 * Returns `{ bark, exposed }`. `exposed` is null when there is no exposed wood, and then `bark` is
 * the source geometry itself. Geometry without groups is all bark. The parts share arrays with the
 * source, so they are only valid while it is unchanged.
 */
export function splitWoodGeometry(geometry) {
  if (!hasExposedWood(geometry)) return { bark: geometry, exposed: null };
  return {
    bark: compactPart(geometry, groupCorners(geometry, WOOD_GROUP.bark)),
    exposed: compactPart(geometry, groupCorners(geometry, WOOD_GROUP.exposed)),
  };
}
