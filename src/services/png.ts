/**
 * PNG reading and writing for `specship_yolo_visual_diff` (SVC-DOC,
 * REQ-SVC-017), on Node's own zlib so no package is added (REQ-LITE-001).
 *
 * Reads 8-bit, non-interlaced PNGs of every colour type (grey, RGB, palette,
 * grey with alpha, RGBA) and all five row filters; writes 8-bit RGBA, RGB or
 * grey. Images are handled as RGBA, four bytes per pixel.
 */

import * as zlib from 'zlib';

export interface Image {
  width: number;
  height: number;
  /** RGBA, row by row, 4 bytes per pixel. */
  data: Uint8Array;
}

export const MAX_PIXELS = 50_000_000;
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export class PngError extends Error {}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode a PNG to RGBA. Throws PngError saying why a file is refused. */
export function decodePng(buf: Buffer): Image {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new PngError('the file is not a PNG image.');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colourType = -1, interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (body.length < len) throw new PngError('the PNG file is cut short.');
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8]!;
      colourType = body[9]!;
      interlace = body[12]!;
    } else if (type === 'PLTE') palette = Buffer.from(body);
    else if (type === 'tRNS') trns = Buffer.from(body);
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (colourType === -1) throw new PngError('the PNG has no header.');
  if (bitDepth !== 8) throw new PngError(`${bitDepth}-bit PNGs are not supported; only 8 bits per channel are.`);
  if (CHANNELS[colourType] === undefined) throw new PngError(`PNG colour type ${colourType} is not valid.`);
  if (interlace !== 0) throw new PngError('interlaced PNGs are not supported.');
  if (width === 0 || height === 0) throw new PngError('the PNG has no pixels.');
  if (width * height > MAX_PIXELS) throw new PngError(`the image has ${width * height} pixels, more than the limit of ${MAX_PIXELS}.`);
  if (colourType === 3 && !palette) throw new PngError('the palette PNG has no palette.');

  const channels = CHANNELS[colourType]!;
  const stride = width * channels;
  let raw: Buffer;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch {
    throw new PngError('the PNG image data is damaged.');
  }
  if (raw.length < (stride + 1) * height) throw new PngError('the PNG image data is cut short.');

  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const up = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[row + x - channels]! : 0;
      const b = y > 0 ? px[up + x]! : 0;
      const c = x >= channels && y > 0 ? px[up + x - channels]! : 0;
      const v = raw[src + x]!;
      let out: number;
      switch (filter) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + b; break;
        case 3: out = v + ((a + b) >> 1); break;
        case 4: out = v + paeth(a, b, c); break;
        default: throw new PngError(`row ${y} uses an unknown filter ${filter}.`);
      }
      px[row + x] = out & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    const s = i * channels;
    switch (colourType) {
      case 0: data[o] = data[o + 1] = data[o + 2] = px[s]!; data[o + 3] = 255; break;
      case 2: data[o] = px[s]!; data[o + 1] = px[s + 1]!; data[o + 2] = px[s + 2]!; data[o + 3] = 255; break;
      case 3: {
        const idx = px[s]!;
        data[o] = palette![idx * 3] ?? 0; data[o + 1] = palette![idx * 3 + 1] ?? 0; data[o + 2] = palette![idx * 3 + 2] ?? 0;
        data[o + 3] = trns && idx < trns.length ? trns[idx]! : 255;
        break;
      }
      case 4: data[o] = data[o + 1] = data[o + 2] = px[s]!; data[o + 3] = px[s + 1]!; break;
      default: data[o] = px[s]!; data[o + 1] = px[s + 1]!; data[o + 2] = px[s + 2]!; data[o + 3] = px[s + 3]!;
    }
  }
  return { width, height, data };
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

/**
 * Encode RGBA pixels as an 8-bit PNG of colour type 6 (RGBA, default), 2
 * (RGB) or 0 (grey, from the red channel). `filters` gives each row's filter
 * type (0 by default); tests use it to exercise every filter.
 */
export function encodePng(img: Image, opts: { colourType?: 0 | 2 | 6; filters?: readonly number[] } = {}): Buffer {
  const colourType = opts.colourType ?? 6;
  const channels = CHANNELS[colourType]!;
  const stride = img.width * channels;
  const px = Buffer.alloc(stride * img.height);
  for (let i = 0, n = img.width * img.height; i < n; i++) {
    const o = i * 4;
    const s = i * channels;
    if (colourType === 0) px[s] = img.data[o]!;
    else {
      px[s] = img.data[o]!; px[s + 1] = img.data[o + 1]!; px[s + 2] = img.data[o + 2]!;
      if (colourType === 6) px[s + 3] = img.data[o + 3]!;
    }
  }
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    const filter = opts.filters?.[y] ?? 0;
    raw[y * (stride + 1)] = filter;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[row + x - channels]! : 0;
      const b = y > 0 ? px[row - stride + x]! : 0;
      const c = x >= channels && y > 0 ? px[row - stride + x - channels]! : 0;
      const v = px[row + x]!;
      const pred = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : 0;
      raw[y * (stride + 1) + 1 + x] = (v - pred) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Whether pixel `i` differs between two same-size images by more than `tolerance` in any channel. */
const differs = (a: Image, b: Image, i: number, tolerance: number): boolean => {
  const o = i * 4;
  return Math.abs(a.data[o]! - b.data[o]!) > tolerance || Math.abs(a.data[o + 1]! - b.data[o + 1]!) > tolerance
    || Math.abs(a.data[o + 2]! - b.data[o + 2]!) > tolerance || Math.abs(a.data[o + 3]! - b.data[o + 3]!) > tolerance;
};

/** The number of differing pixels of two same-size images (REQ-SVC-017.P2). */
export function comparePixels(a: Image, b: Image, tolerance = 0): number {
  if (a.width !== b.width || a.height !== b.height) throw new PngError('the images have different sizes.');
  let n = 0;
  for (let i = 0, total = a.width * a.height; i < total; i++) if (differs(a, b, i, tolerance)) n++;
  return n;
}

/** Differing pixels in red over a faded copy of `b`. */
export function differenceImage(a: Image, b: Image, tolerance = 0): Image {
  const data = new Uint8Array(b.data.length);
  for (let i = 0, total = b.width * b.height; i < total; i++) {
    const o = i * 4;
    if (differs(a, b, i, tolerance)) {
      data[o] = 255; data[o + 1] = 0; data[o + 2] = 0;
    } else {
      for (let c = 0; c < 3; c++) data[o + c] = 255 - Math.round((255 - b.data[o + c]!) * 0.3);
    }
    data[o + 3] = 255;
  }
  return { width: b.width, height: b.height, data };
}
