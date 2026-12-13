// Minimal PNG chunk tools (browser and Node): write/read an uncompressed iTXt
// text chunk. Stills carry their full state under the keyword "reciprocal-state",
// so a PNG on its own can restore the sketch that made it.

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}
export function crc32(bytes, start = 0, end = bytes.length) {
  const t = crcTable();
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = t[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isPNG(b) { return b && b.length > 8 && SIG.every((x, i) => b[i] === x); }

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** List chunks: [{type, start (of length field), dataStart, length}] */
export function chunks(b) {
  if (!isPNG(b)) throw new Error('not a PNG file');
  const out = [];
  let o = 8;
  while (o + 8 <= b.length) {
    const length = u32(b, o);
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    out.push({ type, start: o, dataStart: o + 8, length });
    o += 12 + length;
    if (type === 'IEND') break;
  }
  return out;
}

/** Return a new PNG with an iTXt chunk (keyword, UTF-8 text) inserted before IEND. */
export function addITXt(png, keyword, text) {
  const enc = new TextEncoder();
  const kw = enc.encode(keyword);
  const tx = enc.encode(text);
  // keyword \0 compressionFlag(0) compressionMethod(0) languageTag \0 translatedKeyword \0 text
  const data = new Uint8Array(kw.length + 5 + tx.length);
  data.set(kw, 0);
  let o = kw.length;
  data[o++] = 0; data[o++] = 0; data[o++] = 0; data[o++] = 0; data[o++] = 0;
  data.set(tx, o);
  const chunk = new Uint8Array(12 + data.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, data.length);
  chunk.set([105, 84, 88, 116], 4); // 'iTXt'
  chunk.set(data, 8);
  dv.setUint32(8 + data.length, crc32(chunk, 4, 8 + data.length));
  const iend = chunks(png).find((c) => c.type === 'IEND');
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, iend.start), 0);
  out.set(chunk, iend.start);
  out.set(png.subarray(iend.start), iend.start + chunk.length);
  return out;
}

/** Text of the first iTXt (uncompressed) or tEXt chunk with this keyword, or null. */
export function readText(png, keyword) {
  const dec = new TextDecoder();
  for (const c of chunks(png)) {
    if (c.type !== 'iTXt' && c.type !== 'tEXt') continue;
    const d = png.subarray(c.dataStart, c.dataStart + c.length);
    const z = d.indexOf(0);
    if (z < 0 || dec.decode(d.subarray(0, z)) !== keyword) continue;
    if (c.type === 'tEXt') return new TextDecoder('latin1').decode(d.subarray(z + 1));
    if (d[z + 1] !== 0) throw new Error('compressed iTXt is not supported');
    let o = z + 3;
    o = d.indexOf(0, o) + 1; // language tag
    o = d.indexOf(0, o) + 1; // translated keyword
    return dec.decode(d.subarray(o));
  }
  return null;
}

/** Width and height from the IHDR chunk (no pixels are decoded), or null if the header is missing or truncated. */
export function pngSize(png) {
  const ihdr = chunks(png)[0];
  if (!ihdr || ihdr.type !== 'IHDR' || ihdr.length < 8 || ihdr.dataStart + 8 > png.length) return null;
  return { width: u32(png, ihdr.dataStart), height: u32(png, ihdr.dataStart + 4) };
}
