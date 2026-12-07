export function histogramSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== 64 || right.length !== 64) return 0;
  let overlap = 0;
  for (let index = 0; index < 64; index++) {
    const a = Number(left[index]), b = Number(right[index]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) return 0;
    overlap += Math.min(a, b);
  }
  return Math.max(0, Math.min(1, overlap));
}
