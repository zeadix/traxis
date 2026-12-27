import type { ReviewEvent } from "../EventTrack";
import { finite, median, parseCondition, type Samples } from "../analysis.ts";

export type RuleInput = { id: number; text: string };
export type ScanRequest = { rules: RuleInput[]; combine: "and" | "or" };
export type Audit = {
  events: ReviewEvent[];
  total: number;
  inspected: number;
  incomplete: string[];
  request: ScanRequest;
};
export type Rule = NonNullable<ReturnType<typeof parseCondition>>;

export function ruleOf(text: string) {
  const rule = parseCondition(text);
  return rule?.name && finite(rule.value) && finite(rule.ms) ? rule : undefined;
}

// Keep one open run between read windows. Do not bridge missing, out-of-order
// or distant samples, even when the values on both sides match the rule.
export function signalRuns(rule: Rule, title: string, emit: (event: ReviewEvent) => void) {
  let open: {from:number; to:number; at:number; peak:number} | undefined;
  let period = 0;
  function finish() {
    if (open && open.to - open.from >= rule.ms * 1e6) {
      const {from, to, at, peak} = open;
      emit({from, to, at, label: title+" · "+peak, kind:"signals", original:at, clock:"log"});
    }
    open = undefined;
  }
  return {
    finish,
    read(samples: Samples) {
      const {times,values} = samples;
      period = median(times.slice(1).map((t,i)=>t-times[i]).filter(n=>n>0)) || period;
      for (let i=0;i<times.length;i++) {
        const time = times[i], value = values[i];
        if (open && (time < open.to || (period && time - open.to > period * 3))) finish();
        if (!finite(value) || !(
          rule.op === ">" ? value>rule.value : rule.op === ">=" ? value>=rule.value :
          rule.op === "<" ? value<rule.value : rule.op === "<=" ? value<=rule.value : value===rule.value
        )) { finish(); continue; }
        open ??= {from:time, to:time, at:time, peak:value};
        open.to = time;
        if (rule.op.startsWith("<") ? value < open.peak : value > open.peak) {
          open.at = time;
          open.peak = value;
        }
      }
    }
  };
}

// AND means exact overlap on the recording clock. A peak outside the common
// interval cannot be used as the seek target. No nearest-sample interpolation.
export function overlap(a: ReviewEvent[], b: ReviewEvent[], emit: (e: ReviewEvent) => void) {
  for (let i=0,j=0;i<a.length && j<b.length;) {
    const left = a[i], right = b[j];
    const x = left.to ?? left.at, y = right.to ?? right.at;
    const from = Math.max(left.from,right.from), to = Math.min(x,y);
    if (from<=to) emit({kind:"signals",at:from,from,to,label:left.label+" ∩ "+right.label,clock:"log",original:from});
    if (x<=y) i++;
    if (x>=y) j++;
  }
}

export type Anomaly = "gap" | "duplicate" | "reverse";
export function timingAudit(report: (at:number, kind:Anomaly, delta:number)=>void) {
  let last: number | undefined;
  let period = 0;
  return (times:number[]) => {
    if (!times.length) return;
    const steps = times.slice(1).map((t,i)=>t-times[i]).filter(n=>n>0);
    const typical = median(steps);
    // Check the first sample against the previous window, even when a
    // one-message segment supplies no period estimate of its own.
    for (const at of times) {
      if (last!==undefined) {
        const delta = at-last;
        const baseline = period || typical;
        if (delta<=0) report(at,delta===0?"duplicate":"reverse",delta);
        else if (baseline && delta>=2*baseline) report(at,"gap",delta);
      }
      period = typical || period;
      last = at;
    }
  };
}

export function filterEvents(rows: ReviewEvent[], phrase: string) {
  const terms = phrase.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return rows;
  return rows.filter(row=>{
    const label = row.label.toLowerCase();
    return terms.every(term=>label.includes(term));
  });
}
