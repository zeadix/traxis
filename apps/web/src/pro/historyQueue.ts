import { expandBatch, type Batch, type Stamp } from "./historyBatch.ts";

type Task = { id: number; batch: Batch; done?: (points: Stamp[]) => void };

/** One shared worker. Each history reader can have at most one outstanding
 * batch. Cancelling an active batch discards its reply, without killing another
 * panel's pending work. No worker survives the last reader. */
export class HistoryQueue {
  private readonly create: () => Worker;
  private worker?: Worker;
  private active?: Task;
  private pending: Task[] = [];
  private sequence = 0;
  private owners = 0;
  private failed = false;
  private timeout?: ReturnType<typeof setTimeout>;

  constructor(create = () => new Worker(new URL("./history.worker.ts", import.meta.url), {type:"module"})) {
    this.create = create;
  }

  retain() {
    this.owners++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (--this.owners > 0) return;
      this.stop();
      this.pending = [];
      this.active = undefined;
      this.failed = false;
    };
  }

  run(batch: Batch, done: (points: Stamp[]) => void) {
    const task: Task = { id: ++this.sequence, batch, done };
    this.pending.push(task);
    this.pump();
    return () => {
      task.done = undefined;
      const i = this.pending.indexOf(task);
      if (i >= 0) this.pending.splice(i, 1);
    };
  }

  private stop() {
    clearTimeout(this.timeout);
    this.worker?.terminate();
    this.worker = undefined;
  }

  private pump() {
    if (this.active) return;
    const task = this.pending.shift();
    if (!task) return;
    this.active = task;
    const finish = (points?: Stamp[]) => {
      if (this.active !== task) return;
      clearTimeout(this.timeout);
      this.active = undefined;
      if (this.worker) {
        this.worker.onmessage = null;
        this.worker.onmessageerror = null;
        this.worker.onerror = null;
      }
      try {
        task.done?.(points ?? expandBatch(task.batch));
      } finally {
        this.pump();
      }
    };
    const fail = () => {
      if (this.active !== task) return;
      this.stop();
      this.failed = true;
      finish();
    };
    // Incremental playback usually has just one prepared sample. Sending
    // it through structured clone twice costs more than reading it directly.
    if (this.failed || (task.batch.frames.length <= 4 &&
      task.batch.frames.every(f => f.packets.every(p => p.type === "decoded")))) {
      queueMicrotask(() => finish());
      return;
    }
    try {
      const worker = this.worker ??= this.create();
      worker.onmessage = ({data}) => {
        if (data?.id !== task.id) return;
        if (!Array.isArray(data.points) || data.points.length !== task.batch.frames.length) return fail();
        finish(data.points);
      };
      worker.onerror = worker.onmessageerror = fail;
      this.timeout = setTimeout(fail, 4000);
      // The datasource may share underlying buffers with other panels.
      worker.postMessage({ id: task.id, batch: task.batch });
    } catch {
      queueMicrotask(fail);
    }
  }
}

export const historyQueue = new HistoryQueue();
