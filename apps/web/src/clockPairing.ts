export const clockComparisonLimit = 65_536;

function ordered(times: readonly number[]) {
  return times.every((time, i) => Number.isFinite(time) && (i === 0 || time > times[i - 1]));
}

function nearestIndices(from: readonly number[], to: readonly number[]) {
  const indices = new Int32Array(from.length);
  let j = 0;
  for (let i = 0; i < from.length; i++) {
    const time = from[i];
    while (j + 1 < to.length && Math.abs(to[j + 1] - time) < Math.abs(to[j] - time)) j++;
    indices[i] = j;
  }
  return indices;
}

/** Both topics must choose the other sample as their nearest, so a slowly
 * sampled topic cannot appear in more than one pair. Ties prefer the earlier
 * sample. The caller must choose compatible clocks before comparing their values. */
export function alignClocks(a: readonly number[], b: readonly number[], toleranceNs: number) {
  if (!a.length || !b.length || a.length > clockComparisonLimit || b.length > clockComparisonLimit ||
      !Number.isFinite(toleranceNs) || toleranceNs < 0 || !ordered(a) || !ordered(b)) return;
  const forward = nearestIndices(a, b);
  const backward = nearestIndices(b, a);
  const pairs: { a: number; b: number; delta: number }[] = [];
  let worst: typeof pairs[number] | undefined;
  for (let i = 0; i < a.length; i++) {
    const j = forward[i];
    const delta = b[j] - a[i];
    if (backward[j] === i && Math.abs(delta) <= toleranceNs) {
      const pair = { a: i, b: j, delta };
      if (!worst || Math.abs(delta) > Math.abs(worst.delta)) worst = pair;
      pairs.push(pair);
    }
  }
  const sorted = pairs.map(pair => Math.abs(pair.delta)).sort((x, y) => x - y);
  return { pairs, worst, p95: sorted[Math.ceil(sorted.length * 0.95) - 1], unmatchedA: a.length - pairs.length, unmatchedB: b.length - pairs.length };
}
