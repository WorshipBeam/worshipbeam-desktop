// A small QR code encoder for short texts (a web address): byte mode, error correction level M, versions 1 to 10
// (up to 213 bytes). Returns the code as rows of booleans (true = dark module), or null when the text is too long.

// Per version, for level M: [data codewords per block ..., error-correction codewords per block, alignment centers]
const VERSIONS = [
  null,
  { ec: 10, blocks: [[1, 16]], align: [] },
  { ec: 16, blocks: [[1, 28]], align: [6, 18] },
  { ec: 26, blocks: [[1, 44]], align: [6, 22] },
  { ec: 18, blocks: [[2, 32]], align: [6, 26] },
  { ec: 24, blocks: [[2, 43]], align: [6, 30] },
  { ec: 16, blocks: [[4, 27]], align: [6, 34] },
  { ec: 18, blocks: [[4, 31]], align: [6, 22, 38] },
  { ec: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { ec: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { ec: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
];

const dataCodewords = (v) => VERSIONS[v].blocks.reduce((n, [count, size]) => n + count * size, 0);

// ----- Reed-Solomon over GF(256) -----
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function generator(degree) {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    g.forEach((c, j) => {
      next[j] ^= c;
      next[j + 1] ^= mul(c, EXP[i]);
    });
    g = next;
  }
  return g;
}

function remainder(data, degree) {
  const g = generator(degree);
  const rest = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    if (factor) g.slice(1).forEach((c, i) => { rest[i] ^= mul(c, factor); });
  }
  return rest;
}

// ----- the codewords -----
function codewords(bytes, v) {
  const capacity = dataCodewords(v);
  const bits = [];
  const put = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, v < 10 ? 8 : 16);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const { ec, blocks } = VERSIONS[v];
  const dataBlocks = [];
  let at = 0;
  for (const [count, size] of blocks) {
    for (let i = 0; i < count; i++) { dataBlocks.push(data.slice(at, at + size)); at += size; }
  }
  const ecBlocks = dataBlocks.map((b) => remainder(b, ec));
  const out = [];
  const longest = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < longest; i++) dataBlocks.forEach((b) => { if (i < b.length) out.push(b[i]); });
  for (let i = 0; i < ec; i++) ecBlocks.forEach((b) => out.push(b[i]));
  return out;
}

// ----- the matrix -----
function bch(value, poly, bitsOfValue, total) {
  let v = value << (total - bitsOfValue);
  for (let i = bitsOfValue - 1; i >= 0; i--) if ((v >> (i + total - bitsOfValue)) & 1) v ^= poly << i;
  return (value << (total - bitsOfValue)) | v;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function build(v, words, mask) {
  const n = 17 + 4 * v;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, dark) => { if (r >= 0 && c >= 0 && r < n && c < n) { m[r][c] = dark; fixed[r][c] = true; } };

  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(r0 + r, c0 + c, r >= 0 && r <= 6 && c >= 0 && c <= 6 && ring !== 2);
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const centers = VERSIONS[v].align;
  for (const r of centers) for (const c of centers) {
    if ((r === 6 && c === 6) || (r === 6 && c === centers.at(-1)) || (r === centers.at(-1) && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  set(n - 8, 8, true); // the always-dark module
  // Reserve the format and version areas (their content is written below).
  for (let i = 0; i < 9; i++) { if (i !== 6) { set(8, i, false); set(i, 8, false); } } // the timing pattern runs through the format areas
  for (let i = 0; i < 8; i++) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }
  set(n - 8, 8, true);
  if (v >= 7) for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) { set(i, n - 11 + j, false); set(n - 11 + j, i, false); }

  // Data, zig-zagging up and down in pairs of columns from the lower right, skipping the timing column.
  let bit = 0;
  const total = words.length * 8;
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const r = up ? n - 1 - k : k;
      for (const c of [right, right - 1]) {
        if (fixed[r][c]) continue;
        const dark = bit < total ? ((words[bit >> 3] >> (7 - (bit & 7))) & 1) === 1 : false;
        bit++;
        m[r][c] = dark !== MASKS[mask](r, c);
      }
    }
  }

  // Format information: level M (00) and the mask, then the version information for big codes.
  const format = bch((0b00 << 3) | mask, 0b10100110111, 5, 15) ^ 0b101010000010010;
  for (let i = 0; i < 15; i++) {
    const dark = ((format >> i) & 1) === 1;
    if (i < 6) m[i][8] = dark; else if (i < 8) m[i + 1][8] = dark; else m[n - 15 + i][8] = dark;
    if (i < 8) m[8][n - 1 - i] = dark; else if (i < 9) m[8][15 - i] = dark; else m[8][15 - i - 1] = dark;
  }
  m[n - 8][8] = true;
  if (v >= 7) {
    const info = bch(v, 0b1111100100101, 6, 18);
    for (let i = 0; i < 18; i++) {
      const dark = ((info >> i) & 1) === 1;
      m[Math.floor(i / 3)][n - 11 + (i % 3)] = dark;
      m[n - 11 + (i % 3)][Math.floor(i / 3)] = dark;
    }
  }
  return m;
}

// The four penalty rules of the standard; the mask with the lowest score is used.
function penalty(m) {
  const n = m.length;
  let score = 0;
  const runs = (line) => {
    let s = 0;
    for (let i = 0; i < n;) {
      let j = i;
      while (j < n && line[j] === line[i]) j++;
      if (j - i >= 5) s += 3 + (j - i - 5);
      i = j;
    }
    return s;
  };
  for (let i = 0; i < n; i++) score += runs(m[i]) + runs(m.map((row) => row[i]));
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const reverse = [...pattern].reverse();
  const hit = (get) => { let s = 0; for (let i = 0; i + 11 <= n; i++) for (const p of [pattern, reverse]) if (p.every((d, k) => get(i + k) === d)) s += 40; return s; };
  for (let i = 0; i < n; i++) score += hit((k) => m[i][k]) + hit((k) => m[k][i]);
  const dark = m.reduce((a, row) => a + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

export function makeQr(text, onlyMask = null) {
  const bytes = [...new TextEncoder().encode(text)];
  let v = 1;
  while (v <= 10 && bytes.length > dataCodewords(v) - (v < 10 ? 2 : 3)) v++;
  if (v > 10) return null;
  const words = codewords(bytes, v);
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    if (onlyMask !== null && mask !== onlyMask) continue;
    const m = build(v, words, mask);
    const score = penalty(m);
    if (score < bestScore) { best = m; bestScore = score; }
  }
  return best;
}

// Draws the code on a canvas in black on white with the quiet zone the standard asks for, so it scans in a dark theme too.
export function drawQr(canvas, matrix, scale = 4) {
  const quiet = 4;
  const size = (matrix.length + quiet * 2) * scale;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  matrix.forEach((row, r) => row.forEach((dark, c) => { if (dark) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale); }));
}
