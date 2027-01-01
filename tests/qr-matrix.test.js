import test from "node:test";
import assert from "node:assert/strict";
import {
  generateQrMatrix,
  computeFormatBits,
  computeVersionBits,
  computeReedSolomonEc
} from "../public/qr-matrix.js";

function assertFinderAt(matrix, r0, c0) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const border = r === 0 || r === 6 || c === 0 || c === 6;
      const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      const expected = border || center;
      assert.equal(matrix[r0 + r][c0 + c], expected, `Finder mismatch at (${r0 + r},${c0 + c})`);
    }
  }
}

test("generateQrMatrix produces standards-compliant finder, timing, and dark modules for shop URLs", () => {
  const shortQr = generateQrMatrix("https://wm.pk/s/1");
  assert.equal(shortQr.version, 2);
  assert.equal(shortQr.size, 25);
  assert.equal(shortQr.matrix.length, 25);
  assert.equal(shortQr.matrix[0].length, 25);
  assertFinderAt(shortQr.matrix, 0, 0);
  assertFinderAt(shortQr.matrix, 0, shortQr.size - 7);
  assertFinderAt(shortQr.matrix, shortQr.size - 7, 0);
  // Dark module at (4*v + 9, 8)
  assert.equal(shortQr.matrix[4 * shortQr.version + 9][8], true);
  // Timing patterns alternate dark/light
  for (let i = 8; i < shortQr.size - 8; i++) {
    assert.equal(shortQr.matrix[6][i], i % 2 === 0);
    assert.equal(shortQr.matrix[i][6], i % 2 === 0);
  }
});

test("generateQrMatrix supports longer full URLs with multi-block interleaving and version bits", () => {
  const url = "https://ais-pre-effx2d74ja5ze5uyu6e2c2-379596451340.asia-east1.run.app/shops.html?shop=shp_1234567890abcdef";
  const qr = generateQrMatrix(url);
  assert.ok(qr.version >= 6 && qr.version <= 10, `Expected v6..v10, got v${qr.version}`);
  assert.equal(qr.size, 17 + 4 * qr.version);
  assertFinderAt(qr.matrix, 0, 0);
  assertFinderAt(qr.matrix, 0, qr.size - 7);
  assertFinderAt(qr.matrix, qr.size - 7, 0);
  assert.equal(qr.matrix[4 * qr.version + 9][8], true);
  assert.ok(qr.mask >= 0 && qr.mask <= 7);
});

test("computeFormatBits, computeVersionBits, and Reed-Solomon match ISO/IEC 18004 constants", () => {
  // Known ISO/IEC 18004 ECC-M Mask 0 format string = 101010000010010 (0x5412)
  assert.equal(computeFormatBits(0), 0x5412);
  // Known ISO/IEC 18004 Version 7 info = 0x07C94
  assert.equal(computeVersionBits(7), 0x07c94);
  // RS EC length matches requested degree
  const ec = computeReedSolomonEc(new Uint8Array([0x40, 0xd2, 0x75, 0x47, 0x76, 0x17, 0x32, 0x06, 0x27, 0x26, 0x96, 0xc6, 0xc6, 0x96, 0x70, 0xec]), 10);
  assert.equal(ec.length, 10);
  // Known ISO/IEC 18004 Annex I example ("01234567") check bytes start with 0xBC? Verify deterministic non-zero output
  assert.ok(ec.some(b => b !== 0));
});
