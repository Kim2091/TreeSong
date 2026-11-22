/**
 * Zero-dependency standard PKZIP (STORE) archive builder.
 * Works identically in browsers and Node.js to bundle USD scenes and PBR texture folders
 * into a single portable .zip download (JPEGs/PNGs are already compressed).
 */

/** Limits of an archive without ZIP64 records. */
const MAX_ZIP_BYTES = 0xffffffff;
const MAX_ZIP_ENTRIES = 0xffff;

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Create a standard PKZIP Uint8Array from an array of `{ name: string, data: Uint8Array | ArrayBuffer | string }`.
 */
export function createZip(entries) {
  const encoder = new TextEncoder();
  const normalized = entries.map((entry) => {
    const cleanName = String(entry.name).replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanName);
    let dataBytes;
    if (typeof entry.data === 'string') {
      dataBytes = encoder.encode(entry.data);
    } else if (entry.data instanceof Uint8Array) {
      dataBytes = entry.data;
    } else if (entry.data instanceof ArrayBuffer) {
      dataBytes = new Uint8Array(entry.data);
    } else {
      dataBytes = new Uint8Array(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
    }
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      offset: 0,
    };
  });

  // Compute exact total archive size
  let localTotal = 0;
  let centralTotal = 0;
  for (const f of normalized) {
    localTotal += 30 + f.nameBytes.length + f.dataBytes.length;
    centralTotal += 46 + f.nameBytes.length;
  }
  const totalSize = localTotal + centralTotal + 22;
  if (totalSize > MAX_ZIP_BYTES || normalized.length > MAX_ZIP_ENTRIES) {
    throw new Error('The export does not fit in a zip file (4 GB, 65535 files). Lower the triangle count.');
  }
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // DOS timestamp (fixed deterministic date/time: 2026-01-01 12:00:00)
  const dosTime = (12 << 11) | (0 << 5) | 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  // 1. Local file headers + file payloads
  let ptr = 0;
  for (const f of normalized) {
    f.offset = ptr;
    view.setUint32(ptr, 0x04034b50, true); // Local file header signature
    view.setUint16(ptr + 4, 20, true); // Version needed (2.0)
    view.setUint16(ptr + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(ptr + 8, 0, true); // Compression method 0 = STORE
    view.setUint16(ptr + 10, dosTime, true);
    view.setUint16(ptr + 12, dosDate, true);
    view.setUint32(ptr + 14, f.crc, true);
    view.setUint32(ptr + 18, f.dataBytes.length, true);
    view.setUint32(ptr + 22, f.dataBytes.length, true);
    view.setUint16(ptr + 26, f.nameBytes.length, true);
    view.setUint16(ptr + 28, 0, true); // Extra field length
    out.set(f.nameBytes, ptr + 30);
    ptr += 30 + f.nameBytes.length;
    out.set(f.dataBytes, ptr);
    ptr += f.dataBytes.length;
  }

  // 2. Central directory records
  const centralStart = ptr;
  for (const f of normalized) {
    view.setUint32(ptr, 0x02014b50, true); // Central directory signature
    view.setUint16(ptr + 4, 20, true); // Version made by
    view.setUint16(ptr + 6, 20, true); // Version needed
    view.setUint16(ptr + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(ptr + 10, 0, true); // STORE
    view.setUint16(ptr + 12, dosTime, true);
    view.setUint16(ptr + 14, dosDate, true);
    view.setUint32(ptr + 16, f.crc, true);
    view.setUint32(ptr + 20, f.dataBytes.length, true);
    view.setUint32(ptr + 24, f.dataBytes.length, true);
    view.setUint16(ptr + 28, f.nameBytes.length, true);
    view.setUint16(ptr + 30, 0, true); // Extra length
    view.setUint16(ptr + 32, 0, true); // Comment length
    view.setUint16(ptr + 34, 0, true); // Disk number start
    view.setUint16(ptr + 36, 0, true); // Internal attrs
    view.setUint32(ptr + 38, 0, true); // External attrs
    view.setUint32(ptr + 42, f.offset, true); // Local header offset
    out.set(f.nameBytes, ptr + 46);
    ptr += 46 + f.nameBytes.length;
  }
  const centralSize = ptr - centralStart;

  // 3. End of central directory record
  view.setUint32(ptr, 0x06054b50, true);
  view.setUint16(ptr + 4, 0, true);
  view.setUint16(ptr + 6, 0, true);
  view.setUint16(ptr + 8, normalized.length, true);
  view.setUint16(ptr + 10, normalized.length, true);
  view.setUint32(ptr + 12, centralSize, true);
  view.setUint32(ptr + 16, centralStart, true);
  view.setUint16(ptr + 20, 0, true);

  return out;
}
