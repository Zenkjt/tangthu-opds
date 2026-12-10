import assert from 'node:assert/strict';
import { encodeBmp, assertProfile } from '../renderer.js';

function image(width, height, values) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < values.length; p++) {
    const i = p * 4;
    data[i] = data[i + 1] = data[i + 2] = values[p];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

async function bytes(blob) { return new Uint8Array(await blob.arrayBuffer()); }

for (const bitDepth of [1, 4, 8, 24]) {
  const palette = bitDepth === 1 ? [255, 0]
    : bitDepth === 4 ? [0, 85, 170, 255]
    : bitDepth === 8 ? Array.from({ length: 256 }, (_, i) => i)
    : undefined;
  const profile = { width: 9, height: 3, bitDepth, ...(palette ? { palette } : {}) };
  const bmp = await bytes(encodeBmp(image(9, 3, Array.from({ length: 27 }, (_, i) => i * 9)), profile, { dithering: 'none' }));
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const expectedPalette = palette?.length ?? 0;
  const offset = 54 + expectedPalette * 4;
  const stride = Math.floor((9 * bitDepth + 31) / 32) * 4;
  assert.equal(String.fromCharCode(bmp[0], bmp[1]), 'BM');
  assert.equal(view.getUint32(2, true), bmp.length);
  assert.equal(view.getUint32(10, true), offset);
  assert.equal(view.getInt32(18, true), 9);
  assert.equal(view.getInt32(22, true), 3);
  assert.equal(view.getUint16(28, true), bitDepth);
  assert.equal(bmp.length, offset + stride * 3);
  assert.equal(view.getUint32(46, true), expectedPalette);
}

const x4 = { width: 480, height: 800, bitDepth: 4, palette: [0, 85, 170, 255] };
assertProfile(x4);
const x4Bmp = await bytes(encodeBmp(image(480, 800, new Array(480 * 800).fill(255)), x4, { dithering: 'none' }));
const x4View = new DataView(x4Bmp.buffer, x4Bmp.byteOffset, x4Bmp.byteLength);
assert.equal(x4View.getUint32(10, true), 70);
assert.equal(x4View.getUint32(46, true), 4);
assert.equal(x4Bmp.length, 70 + 240 * 800);
console.log('PASS: BMP 1/4/8/24-bit; row padding; variable palettes; X4 reference profile.');
