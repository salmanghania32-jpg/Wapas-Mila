// Pure, zero-dependency ISO/IEC 18004 QR Code matrix generator (Byte mode, ECC Level M, Versions 1–10).
// Produces a 100% standards-compliant boolean module matrix scannable by any phone camera.

const ECC_M_TABLE = Object.freeze({
  1:  { size: 21, totalData: 16,  ecPerBlock: 10, blocks: [[1, 16]],          align: [] },
  2:  { size: 25, totalData: 28,  ecPerBlock: 16, blocks: [[1, 28]],          align: [6, 18] },
  3:  { size: 29, totalData: 44,  ecPerBlock: 26, blocks: [[1, 44]],          align: [6, 22] },
  4:  { size: 33, totalData: 64,  ecPerBlock: 18, blocks: [[2, 32]],          align: [6, 26] },
  5:  { size: 37, totalData: 86,  ecPerBlock: 24, blocks: [[2, 43]],          align: [6, 30] },
  6:  { size: 41, totalData: 108, ecPerBlock: 16, blocks: [[4, 27]],          align: [6, 34] },
  7:  { size: 45, totalData: 124, ecPerBlock: 18, blocks: [[4, 31]],          align: [6, 22, 38] },
  8:  { size: 49, totalData: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  9:  { size: 53, totalData: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
  10: { size: 57, totalData: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] }
});

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function polyMul(p, q) {
  const out = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < q.length; j++) {
      out[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return out;
}

function rsGeneratorPoly(degree) {
  let g = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    g = polyMul(g, new Uint8Array([1, GF_EXP[i]]));
  }
  return g;
}

export function computeReedSolomonEc(dataBytes, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const msg = new Uint8Array(dataBytes.length + ecLen);
  msg.set(dataBytes, 0);
  for (let i = 0; i < dataBytes.length; i++) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return msg.slice(dataBytes.length);
}

function encodeUtf8(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(String(str));
  }
  const s = unescape(encodeURIComponent(String(str)));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function pickVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const totalBitsNeeded = 4 + countBits + byteLen * 8;
    if (totalBitsNeeded <= ECC_M_TABLE[v].totalData * 8) return v;
  }
  throw new Error("URL is too long for QR poster (max 213 bytes).");
}

function buildDataCodewords(bytes, version) {
  const spec = ECC_M_TABLE[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const maxBits = spec.totalData * 8;
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    out[idx++] = b;
  }
  // Alternate pad bytes 0xEC, 0x11
  let toggle = true;
  while (idx < spec.totalData) {
    out[idx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }
  return out;
}

function interleaveBlocks(dataCw, version) {
  const spec = ECC_M_TABLE[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, len] of spec.blocks) {
    for (let b = 0; b < count; b++) {
      const slice = dataCw.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
    }
  }

  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  return new Uint8Array(out);
}

// BCH(15, 5) format bits for ECC Level M (00) and mask pattern (0..7)
export function computeFormatBits(maskId) {
  const data = (0b00 << 3) | (maskId & 7);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

// BCH(18, 6) version info bits for versions 7..40
export function computeVersionBits(version) {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function createEmptyGrid(size) {
  return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
}

function placeFinder(modules, reserved, r0, c0) {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isBorder = inOuter && (dr === 0 || dr === 6 || dc === 0 || dc === 6);
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      modules[r][c] = isBorder || isCenter ? 1 : 0;
      reserved[r][c] = 1;
    }
  }
}

function placeAlignment(modules, reserved, rCenter, cCenter) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = rCenter + dr;
      const c = cCenter + dc;
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      modules[r][c] = dark ? 1 : 0;
      reserved[r][c] = 1;
    }
  }
}

function placeFormatBits(modules, maskId) {
  const size = modules.length;
  const bits = computeFormatBits(maskId);
  const getBit = i => (bits >>> i) & 1;

  // Around top-left finder
  for (let i = 0; i <= 5; i++) modules[8][i] = getBit(14 - i);
  modules[8][7] = getBit(8);
  modules[8][8] = getBit(7);
  modules[7][8] = getBit(6);
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = getBit(5 - i);

  // Split across bottom-left and top-right
  for (let i = 0; i <= 6; i++) modules[size - 1 - i][8] = getBit(14 - i);
  for (let i = 0; i <= 7; i++) modules[8][size - 8 + i] = getBit(7 - i);
}

function reserveFormatAndVersion(modules, reserved, version) {
  const size = modules.length;
  // Format areas
  for (let i = 0; i <= 8; i++) {
    reserved[8][i] = 1;
    reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }
  // Always-dark module
  modules[size - 8][8] = 1;
  reserved[size - 8][8] = 1;

  // Version info for v >= 7
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      modules[b][a] = bit;
      reserved[b][a] = 1;
      modules[a][b] = bit;
      reserved[a][b] = 1;
    }
  }
}

function computePenalty(modules) {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: runs of 5+ same color in rows and columns
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === modules[r][c - 1]) run++;
      else {
        if (run >= 5) penalty += run - 2;
        run = 1;
      }
    }
    if (run >= 5) penalty += run - 2;
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === modules[r - 1][c]) run++;
      else {
        if (run >= 5) penalty += run - 2;
        run = 1;
      }
    }
    if (run >= 5) penalty += run - 2;
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 with 4 light modules on either side
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (modules[r][c + k] !== p1[k]) m1 = false;
        if (modules[r][c + k] !== p2[k]) m2 = false;
      }
      if (m1 || m2) penalty += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (modules[r + k][c] !== p1[k]) m1 = false;
        if (modules[r + k][c] !== p2[k]) m2 = false;
      }
      if (m1 || m2) penalty += 40;
    }
  }

  // Rule 4: dark module ratio balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (modules[r][c]) dark++;
  }
  const pct = (dark * 100) / (size * size);
  const diff = Math.abs(Math.floor(pct / 5) * 5 - 50);
  const diff2 = Math.abs(Math.ceil(pct / 5) * 5 - 50);
  penalty += Math.min(diff, diff2) * 2;
  return penalty;
}

export function generateQrMatrix(text) {
  const bytes = encodeUtf8(text);
  const version = pickVersion(bytes.length);
  const spec = ECC_M_TABLE[version];
  const size = spec.size;

  const dataCw = buildDataCodewords(bytes, version);
  const allCw = interleaveBlocks(dataCw, version);

  const base = createEmptyGrid(size);
  const reserved = createEmptyGrid(size);
  for (let r = 0; r < size; r++) reserved[r].fill(0);

  placeFinder(base, reserved, 0, 0);
  placeFinder(base, reserved, 0, size - 7);
  placeFinder(base, reserved, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0 ? 1 : 0;
    if (!reserved[6][i]) { base[6][i] = bit; reserved[6][i] = 1; }
    if (!reserved[i][6]) { base[i][6] = bit; reserved[i][6] = 1; }
  }

  // Alignment patterns (skip corners overlapping finder patterns)
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (reserved[r][c]) continue;
      placeAlignment(base, reserved, r, c);
    }
  }

  reserveFormatAndVersion(base, reserved, version);

  // Place data bits in upward/downward zig-zag columns
  let bitIdx = 0;
  const totalBits = allCw.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (allCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Pick lowest-penalty mask
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestGrid = null;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map(row => Int8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && maskBit(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    placeFormatBits(candidate, mask);
    const p = computePenalty(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  const matrix = bestGrid.map(row => Array.from(row, v => v === 1));
  return { version, size, mask: bestMask, matrix };
}
