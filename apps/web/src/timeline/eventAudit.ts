import type { ReviewEvent } from "../EventTrack";
import { finite, median, parseCondition, type Samples } from "../analysis.ts";

export type RuleInput = { id: number; text: string; join?: "and" | "or" };
export type ScanRequest = { rules: RuleInput[]; combine: "and" | "or"; health?: {fixed:string; target:string; ageMs:number} };
export type Audit = {
  events: ReviewEvent[];
  total: number;
  inspected: number;
  incomplete: string[];
  request: ScanRequest;
};
export type Rule = NonNullable<ReturnType<typeof parseCondition>>;

export function ruleOf(text: string) {
  const body = text.trim().replace(/^[(]+|[)]+$/g, "");
  if (/[()]/.test(body)) return;
  const rule = parseCondition(body);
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

// Block statistics count whole blocks (including neighboring channels).
// Descend only into occupied, expensive windows. A long empty span must
// never cause a loop proportional to the absolute timestamp or elapsed days.
export class AuditLimit extends Error {}
export type WindowStats = {blocks:number; messages:number; bytes:number};
export async function* auditWindows(start:number,end:number,stats:(from:number,to:number)=>WindowStats|undefined,
  signal:AbortSignal, target={messages:16384,bytes:16*1024*1024}) {
  const stack=[{from:start,to:end,stagnant:0,parent:undefined as WindowStats|undefined}];
  let budgetAt=performance.now();
  while (stack.length) {
    if (performance.now()-budgetAt>=10) {
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      budgetAt=performance.now();
    }
    signal.throwIfAborted();
    const {from,to,parent,stagnant}=stack.pop()!;
    const size=stats(Math.max(0,from-4096),to+4096);
    if (size?.blocks===0) continue;
    const unchanged=size && parent && size.blocks===parent.blocks && size.messages===parent.messages &&
      size.bytes===parent.bytes ? stagnant+1 : 0;
    if (size && (size.messages>target.messages || size.bytes>target.bytes || size.blocks>512)) {
      const middle=from+Math.floor((to-from)/2);
      if (middle>from && middle<to && unchanged<3) {
        stack.push({from:middle,to,parent:size,stagnant:unchanged},{from,to:middle,parent:size,stagnant:unchanged});
        continue;
      }
      // A single very dense block (or many identical timestamps) may not
      // split any further. Fail visibly instead of sampling or allocating it.
      if (size.messages>65536 || size.bytes>64*1024*1024) throw new AuditLimit();
    }
    yield {from,to};
  }
}


// Expand into OR alternatives of AND runs. With eight input conditions
// there can be at most 18 alternatives. Intersect each separately so two
// overlapping alternatives never lose a contributor in the two-pointer scan.
export function ruleGroups(rules: RuleInput[], combine: ScanRequest["combine"]) {
  if (!rules.length || rules.length > 8) return;
  const ops: ("and"|"or"|"(")[] = [];
  const groups: number[][][] = [];
  const reduce = () => {
    const right = groups.pop()!, left = groups.pop()!;
    groups.push(ops.pop()==="or" ? left.concat(right) :
      left.flatMap(a => right.map(b => a.concat(b))));
  };
  for (const [i, rule] of rules.entries()) {
    if (i) {
      const op = rule.join ?? combine;
      while (ops.length && ops.at(-1)!=="(" && (op==="or" || ops.at(-1)==="and")) reduce();
      ops.push(op);
    }
    const text = rule.text?.trim() ?? "";
    const open = text.match(/^[(]+/)?.[0].length ?? 0;
    const close = text.match(/[)]+$/)?.[0].length ?? 0;
    if (open + ops.length > 16 || close > 16 || /[()]/.test(text.slice(open,text.length-close))) return;
    for (let j=0;j<open;j++) ops.push("(");
    groups.push([[i]]);
    for (let j=0;j<close;j++) {
      while (ops.length && ops.at(-1)!=="(") reduce();
      if (ops.pop()!=="(") return;
    }
  }
  if (ops.includes("(")) return;
  while (ops.length) reduce();
  return groups[0];
}

export function matchGroups(request:ScanRequest, rows:ReviewEvent[][], emit:(e:ReviewEvent)=>void,
  overflow:()=>void, cap=10000) {
  const alternatives=ruleGroups(request.rules,request.combine);
  if (!alternatives || rows.length!==request.rules.length) throw new RangeError("invalid rule group");
  for (const row of rows) row.sort((a,b)=>a.from-b.from);
  for (const [first,...others] of alternatives) {
    let group=rows[first];
    for (const index of others) {
      const next:ReviewEvent[]=[];
      overlap(group,rows[index],e=>{ if (next.length<cap) next.push(e); else overflow(); });
      group=next;
    }
    group.forEach(emit);
  }
}
