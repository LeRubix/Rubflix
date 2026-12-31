/**
 * QR code for the phone remote's link. Only what that needs: text up to 62 bytes as a
 * version 4 code (33 x 33) with medium error correction. Returns rows of dark modules.
 */
const SIZE = 33;
const BLOCKS = 2;
const DATA_PER_BLOCK = 32;
const ECC_PER_BLOCK = 18;

/** Reed-Solomon remainder over GF(256). */
function errorCorrection(data: number[]): number[] {
  const mul = (x: number, y: number) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  };
  const divisor = Array<number>(ECC_PER_BLOCK).fill(0);
  divisor[ECC_PER_BLOCK - 1] = 1;
  let root = 1;
  for (let i = 0; i < ECC_PER_BLOCK; i++) {
    for (let j = 0; j < ECC_PER_BLOCK; j++) divisor[j] = mul(divisor[j], root) ^ (divisor[j + 1] ?? 0);
    root = mul(root, 2);
  }
  const rest = Array<number>(ECC_PER_BLOCK).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    divisor.forEach((d, i) => { rest[i] ^= mul(d, factor); });
  }
  return rest;
}

export function qrCode(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > 62) throw new Error('Too long for this QR code');

  // Mode (bytes), length, data, terminator, padding.
  let bits = `0100${bytes.length.toString(2).padStart(8, '0')}${bytes.map((b) => b.toString(2).padStart(8, '0')).join('')}0000`;
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const data = (bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2));
  for (let pad = 0xec; data.length < BLOCKS * DATA_PER_BLOCK; pad ^= 0xec ^ 0x11) data.push(pad);
  const blocks = Array.from({ length: BLOCKS }, (_, i) => data.slice(i * DATA_PER_BLOCK, (i + 1) * DATA_PER_BLOCK));
  const interleave = (parts: number[][]) => parts[0].flatMap((_, i) => parts.map((p) => p[i]));
  const stream = [...interleave(blocks), ...interleave(blocks.map(errorCorrection))];

  const grid = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false));
  const fixed = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    grid[y][x] = dark;
    fixed[y][x] = true;
  };
  for (let i = 0; i < SIZE; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const ringed = (cx: number, cy: number, radius: number, light: number[]) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) set(cx + dx, cy + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
    }
  };
  ringed(3, 3, 4, [2, 4]);
  ringed(SIZE - 4, 3, 4, [2, 4]);
  ringed(3, SIZE - 4, 4, [2, 4]);
  ringed(26, 26, 2, [1]);

  // Format: medium correction, mask 0, with its own check bits.
  let rem = 0;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const format = rem ^ 0x5412;
  const bit = (i: number) => ((format >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(SIZE - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, SIZE - 15 + i, bit(i));
  set(8, SIZE - 8, true);

  // Data zigzags up and down in two-module columns from the bottom right.
  let n = 0;
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < SIZE; step++) {
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? SIZE - 1 - step : step;
        if (fixed[y][x]) continue;
        const dark = n < stream.length * 8 && ((stream[n >>> 3] >>> (7 - (n & 7))) & 1) === 1;
        grid[y][x] = dark !== ((x + y) % 2 === 0);
        n++;
      }
    }
  }
  return grid;
}
