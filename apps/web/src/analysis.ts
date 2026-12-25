// Pure functions shared by replay, exports and offline review. All clocks are ns.
export interface Samples {
  times: number[];
  values: (number | null)[];
  sampled?: boolean;
}
export type AlignMode = "exact" | "nearest" | "linear";
export const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export function resample(input: Samples, targets: number[], mode: AlignMode, tolerance: number) {
  let j = 0;
  return targets.map((time) => {
    while (j < input.times.length && input.times[j] < time) j++;
    const t = input.times[j],
      u = input.times[j - 1],
      a = input.values[j - 1],
      b = input.values[j];
    if (t === time) {
      if (mode === "exact") j++;
      return finite(b) ? b : null;
    }
    if (mode === "exact") return null;
    const left = time - u,
      right = t - time;
    if (mode === "nearest") {
      const k = j > 0 && (j === input.times.length || left <= right) ? j - 1 : j;
      const value = input.values[k];
      return Math.abs(input.times[k] - time) <= tolerance && finite(value) ? value : null;
    }
    if (left <= tolerance && right <= tolerance && finite(a) && finite(b) && t > u)
      return a + (b - a) * (left / (t - u));
    return null;
  });
}
export function compare(a: Samples, b: Samples, mode: AlignMode, tolerance: number, threshold: number) {
  const right = resample(b, a.times, mode, tolerance);
  let count = 0,
    sq = 0,
    abs = 0,
    changed = 0,
    first: number | undefined,
    peak: { time: number; delta: number } | undefined;
  const rows = a.times.map((time, i) => {
    const x = a.values[i],
      y = right[i];
    if (!finite(x) || !finite(y)) return [time, x, y, null];
    const delta = Math.abs(x - y);
    count++;
    sq += delta * delta;
    abs += delta;
    if (delta > threshold) {
      changed++;
      first ??= time;
    }
    if (!peak || delta > peak.delta) peak = { time, delta };
    return [time, x, y, delta];
  });
  return {
    rows,
    count,
    changed,
    first,
    peak,
    rmse: count ? Math.sqrt(sq / count) : null,
    mae: count ? abs / count : null,
  };
}
export function median(arr: number[]) {
  const sorted = arr.slice().sort((a, b) => a - b);
  const n = sorted.length;
  return n ? (sorted[n >> 1] + sorted[(n - 1) >> 1]) / 2 : 0;
}
export function health(times: number[], factor = 2) {
  const steps = times.slice(1).map((t, i) => t - times[i]);
  const forward = steps.filter((x) => x > 0),
    period = median(forward);
  const jitter = forward.map((x) => Math.abs(x - period)).sort((a, b) => a - b);
  const events: {
    time: number;
    index: number;
    type: "gap" | "duplicate" | "reverse";
    delta: number;
    estimate: number;
  }[] = [];
  steps.forEach((delta, i) => {
    if (delta <= 0 || delta >= factor * period)
      events.push({
        index: i + 1,
        time: times[i + 1],
        type: delta === 0 ? "duplicate" : delta < 0 ? "reverse" : "gap",
        delta,
        estimate: period > 0 ? Math.max(0, Math.round(delta / period) - 1) : 0,
      });
  });
  return {
    period,
    hz: period ? 1e9 / period : null,
    p95: jitter[Math.max(0, Math.ceil(jitter.length * 0.95) - 1)] ?? null,
    events,
    estimate: events.reduce((s, e) => s + e.estimate, 0),
  };
}
// Time rows are ordered by log time. Duplicate timestamps select the first
// matching sample, and equal distances favour the earlier timestamp.
export function nearestTimeRow(rows: readonly number[][], x: number) {
  let l = 0,
    r = rows.length;
  while (l < r) {
    const m = (l + r) >>> 1;
    if (rows[m][0] < x) l = m + 1;
    else r = m;
  }
  if (l > 0 && (l === rows.length || x - rows[l - 1][0] <= rows[l][0] - x)) l--;
  return l;
}
export function stats(values: Samples["values"]) {
  const v = values.filter(finite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const q = (p: number) => v[Math.floor((v.length - 1) * p)];
  return {
    n: v.length,
    min: v[0],
    q1: q(0.25),
    p50: median(v),
    q3: q(0.75),
    p95: q(0.95),
    max: v[v.length - 1],
    mean,
    sd: Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length),
  };
}
// Whitelisted expression grammar, no eval, property access or dynamic functions.
export function expression(text: string) {
  const tokens = text.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[a-z]+|[^\s]/gi) ?? [];
  if (!tokens.length || tokens.length > 96) throw Error("Invalid expression");
  type Fn = (a: number, b: number | null) => number;
  const ops: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 };
  const funcs: Record<string, (x: number) => number> = {
    abs: Math.abs,
    sqrt: Math.sqrt,
    sin: Math.sin,
    cos: Math.cos,
    log: Math.log,
  };
  let i = 0;
  function parse(min = 0): Fn {
    const token = tokens[i++];
    let f: Fn;
    if (token === "a") f = (a) => a;
    else if (token === "b") f = (_, b) => b ?? NaN;
    else if (token === "-") {
      const neg = parse(3);
      f = (a, b) => -neg(a, b);
    } else if (token === "(" || Object.hasOwn(funcs, token)) {
      if (token !== "(" && tokens[i++] !== "(") throw Error("(");
      const inner = parse();
      if (tokens[i++] !== ")") throw Error(")");
      f = token === "(" ? inner : (a, b) => funcs[token](inner(a, b));
    } else if (finite(Number(token))) f = () => Number(token);
    else throw Error("Invalid token");
    while (i < tokens.length && ops[tokens[i]] >= min) {
      const op = tokens[i++],
        left = f,
        right = parse(ops[op] + (op === "^" ? 0 : 1));
      f = (a, b) => {
        const x = left(a, b),
          y = right(a, b);
        return op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : op === "/" ? x / y : x ** y;
      };
    }
    return f;
  }
  const fn = parse();
  if (i !== tokens.length) throw Error("Unexpected token");
  return fn;
}
export const filters = ["value", "derivative", "integral", "mean", "median", "lowpass"] as const;
export function transform(s: Samples, kind: string, window: number): Samples {
  const n = Math.min(501, Math.max(1, window | 0));
  let sum = 0,
    prev: number | null = null;
  const buf: number[] = [];
  return {
    ...s,
    values: s.values.map((v, i) => {
      const dt = (s.times[i] - s.times[i - 1]) / 1e9;
      if (!(dt > 0) || !finite(v)) {
        sum = 0;
        prev = null;
        buf.length = 0;
      }
      if (!finite(v)) return null;
      const last = prev;
      prev = v;
      if (kind === "derivative") return last === null ? null : (v - last) / dt;
      if (kind === "integral") {
        if (last !== null) sum += ((v + last) * dt) / 2;
        return sum;
      }
      if (kind === "lowpass") {
        prev = last === null ? v : last + (2 / (1 + n)) * (v - last);
        return prev;
      }
      if (kind === "mean" || kind === "median") {
        buf.push(v);
        sum += v;
        if (buf.length > n) sum -= buf.shift()!;
        return kind === "mean" ? sum / buf.length : median(buf);
      }
      return v;
    }),
  };
}
// One-sided magnitude spectrum, Hann coherent-gain correction, reject gaps.
export function spectrum(s: Samples, limit = 4096) {
  const n = 2 ** Math.floor(Math.log2(Math.min(limit, s.times.length)));
  if (n < 8) return null;
  const times = s.times.slice(-n),
    dt = (times[n - 1] - times[0]) / (n - 1);
  if (!(dt > 0) || times.some((t, i) => i && (t <= times[i - 1] || t - times[i - 1] > dt * 2.5))) return null;
  const vals = resample(
    { times, values: s.values.slice(-n) },
    times.map((t, i) => (i === n - 1 ? t : times[0] + dt * i)),
    "linear",
    dt * 2.5,
  );
  if (vals.some((v) => !finite(v))) return null;
  const mean = (vals as number[]).reduce((s, x) => s + x, 0) / n;
  const re = vals.map((v, i) => (v! - mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))),
    im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let step = 2; step <= n; step *= 2)
    for (let k = 0; k < n; k += step)
      for (let j = 0; j < step / 2; j++) {
        const i = k + j,
          q = i + step / 2,
          w = (-2 * Math.PI * j) / step,
          c = Math.cos(w),
          d = Math.sin(w);
        const x = c * re[q] - d * im[q],
          y = d * re[q] + c * im[q];
        re[q] = re[i] - x;
        im[q] = im[i] - y;
        re[i] += x;
        im[i] += y;
      }
  return re
    .slice(0, n / 2 + 1)
    .map((x, i) => [(i * 1e9) / (n * dt), (Math.hypot(x, im[i]) * (i === 0 || i === n / 2 ? 2 : 4)) / n]);
}
export function histogram(v: number[], bins = 32) {
  const s = stats(v);
  if (!s) return [];
  const step = (s.max - s.min) / bins || 1;
  const out = Array.from({ length: s.max === s.min ? 1 : bins }, (_, i) => [s.min + i * step, 0]);
  for (const x of v) out[Math.min(out.length - 1, Math.floor((x - s.min) / step))][1]++;
  return out;
}
// Search the nearest time window first. Expanding backwards avoids fetching
// an entire drive just to compare two adjacent samples near its end.
export async function previousStamp(
  start: number,
  time: number,
  read: (lo: number, hi: number) => Promise<number[] | undefined>,
) {
  let span = 1e9;
  for (let hi = time; hi > start; span *= 4) {
    const lo = Math.max(start, hi - span);
    const times = await read(lo, hi);
    if (!times) return;
    for (let i = times.length - 1; i >= 0; i--) if (times[i] < time) return times[i];
    hi = lo;
  }
}

export function flatten(obj: unknown, cap = 10000) {
  const map = new Map<string, unknown>();
  function visit(x: unknown, path: string, depth: number) {
    if (map.size >= cap || depth > 32) return;
    if (x === null || typeof x !== "object") {
      map.set(path, x);
      return;
    }
    if (Array.isArray(x)) {
      if (!x.length) map.set(path, "[]");
      for (let i = 0; i < x.length && map.size < cap; i++) visit(x[i], path + "[" + i + "]", depth + 1);
      return;
    }
    if (!Object.keys(x).length) map.set(path, "{}");
    for (const [k, v] of Object.entries(x)) {
      if (map.size >= cap) break;
      visit(v, (path ? path + "." : "") + k.replace(/[.\[\]\\]/g, "\\$&"), depth + 1);
    }
  }
  visit(obj, "", 0);
  return map;
}
export function diffFields(before: unknown, after: unknown) {
  const a = flatten(before),
    b = flatten(after);
  return Array.from(new Set([...a.keys(), ...b.keys()]))
    .filter((k) => !Object.is(a.get(k), b.get(k)))
    .map((k) => [k, a.get(k), b.get(k)] as const);
}
export function intervals(s: Samples, op: string, value: number, durationMs: number) {
  const out: { from: number; to: number; peak: number; at: number }[] = [];
  let row: (typeof out)[number] | undefined;
  const close = () => {
    if (row && row.to - row.from >= durationMs * 1e6) out.push(row);
    row = undefined;
  };
  const period = median(
    s.times
      .slice(1)
      .map((v, i) => v - s.times[i])
      .filter((v) => v > 0),
  );
  s.times.forEach((time, i) => {
    const x = s.values[i];
    if (i && time - s.times[i - 1] > period * 3) close();
    if (
      !finite(x) ||
      !(op === ">"
        ? x > value
        : op === ">="
          ? x >= value
          : op === "<"
            ? x < value
            : op === "<="
              ? x <= value
              : x === value)
    ) {
      close();
      return;
    }
    row ??= { from: time, to: time, peak: x, at: time };
    row.to = time;
    if (op.startsWith("<") ? x < row.peak : x > row.peak) {
      row.peak = x;
      row.at = time;
    }
  });
  close();
  return out;
}
export function parseCondition(input: string) {
  const match = input
    .trim()
    .match(
      /^(.*?)(>=|<=|>|<|=|大于等于|小于等于|超过|大于|低于|小于|等于|above|below|over|under)\s*(-?\d+(?:\.\d+)?)(?:\s*[,，]?\s*(?:持续|for)\s*(\d+(?:\.\d+)?)\s*(ms|s|秒|毫秒))?$/i,
    );
  if (!match) return;
  const [, name, raw, num, duration, unit] = match;
  const op = raw.toLowerCase();
  return {
    name: name.trim(),
    op: /大于等于|>=/.test(op)
      ? ">="
      : /小于等于|<=/.test(op)
        ? "<="
        : /大于|超过|above|over|>/.test(op)
          ? ">"
          : /小于|低于|under|below|</.test(op)
            ? "<"
            : "=",
    value: Number(num),
    ms: Number(duration ?? 0) * (/^(ms|毫秒)$/i.test(unit) ? 1 : 1000),
  };
}
export function csv(rows: ReadonlyArray<readonly unknown[]>) {
  return rows
    .map((row) =>
      row
        .map((v) => {
          const raw = v == null ? "" : String(v);
          const safe = typeof v === "string" && /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw;
          return '"' + safe.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
