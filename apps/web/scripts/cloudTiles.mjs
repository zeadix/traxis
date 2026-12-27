// Synthetic benchmark layout only. Keep raw bytes, including the original index,
// in each record. No XVP codec identifiers or persistent format involved.
export const STRIDE = 20;
export function partitionCloud(bytes, cell) {
  if (!Number.isFinite(cell) || cell <= 0 || bytes.byteLength % STRIDE) throw new RangeError("Invalid cloud");
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const groups = new Map();
  for (let i = 0; i < bytes.byteLength; i += STRIDE) {
    const x = Math.floor(input.getFloat32(i, true) / cell);
    const y = Math.floor(input.getFloat32(i + 4, true) / cell);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new RangeError("Invalid point");
    let row = groups.get(y);
    if (!row) groups.set(y, row = new Map());
    let cols = row.get(x);
    if (!cols) row.set(x, cols = []);
    cols.push(i);
  }
  const tiles = [];
  for (const [y, row] of groups) {
    for (const [x, offsets] of row) {
      const raw = new Uint8Array(offsets.length * STRIDE);
      offsets.forEach((offset, j) => raw.set(bytes.subarray(offset, offset + STRIDE), j * STRIDE));
      tiles.push({ raw, x0: x * cell, x1: (x + 1) * cell, y0: y * cell, y1: (y + 1) * cell });
    }
  }
  return tiles;
}

export function intersects(tile, view) {
  // Half-open bounds, consistent with floor(x / cell) on either side of zero.
  return tile.x0 < view.x1 && tile.x1 > view.x0 && tile.y0 < view.y1 && tile.y1 > view.y0;
}
