// Both runners partition their own complete, sorted list. Local runs default to all suites.
export function shard(files, spec = process.env.XV_E2E_SHARD) {
  if (spec === undefined) return files;
  const match = /^(\d+)\/([1-9]\d*)$/.exec(spec);
  const index = Number(match?.[1]), total = Number(match?.[2]);
  if (!Number.isSafeInteger(total) || !(index < total) || total > files.length) {
    throw new Error(`Invalid zero-based XV_E2E_SHARD=${spec} for ${files.length} suites`);
  }
  return files.filter((_, i) => i % total === index);
}
