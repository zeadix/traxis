/** Only normalize search text. The selected value is always the original channel/track ID or path. */
export function topicSearch(input: string) {
  const raw = input.trim();
  const query = raw.toLowerCase();
  const words = query.split(/\s+/);
  const letters = words.join("");
  function score(label: string): number {
    if (!query) return 0;
    const name = label.trim();
    const text = name.toLowerCase();
    if (text === query) return name === raw ? 0 : 1;
    if (text.slice(text.lastIndexOf("/") + 1) === query) return 2;
    if (text.startsWith(query)) return 3;
    if (text.includes("/" + query)) return 4;
    if (text.includes(query)) return 5;
    if (words.length > 1 && words.every(word => text.includes(word))) return 6;
    // Ordered subsequence, e.g. "frimg" matches "/front/image_color".
    let at = 0;
    for (const letter of letters) {
      const next = text.indexOf(letter, at);
      if (next < 0) return Infinity;
      at = next + letter.length;
    }
    return 7;
  }
  return { query, score, matches: (label: string) => score(label) !== Infinity };
}

export interface TopicChoice {
  value: string;
  label: string;
  detail?: string;
  alias?: string;
}

export function topicResults<T extends TopicChoice>(options: T[], input: string, fuzzyFallback = false): T[] {
  const search = topicSearch(input);
  if (!search.query) return options;
  // Bounded rank buckets keep the original order within each group, including duplicate names.
  const ranks: T[][] = Array.from({ length: 9 }, () => []);
  for (const option of options) {
    if (!option.value) continue;
    let rank = search.score(option.label);
    if (option.alias) rank = Math.min(rank,search.score(option.alias));
    if (!Number.isFinite(rank) && option.detail && option.detail.toLowerCase().includes(search.query)) rank = 8;
    if (Number.isFinite(rank)) ranks[rank].push(option);
  }
  // Shared prefixes such as /sensors/cameras/ can weakly match even "rear".
  // For short camera lists keep those matches only if no direct result exists.
  if (fuzzyFallback && ranks.slice(0,7).some(bucket => bucket.length)) ranks[7] = [];
  return ranks.flat();
}
