/**
 * 曲线查询结果的记忆：同一查询在途共享；算完的结果按查询键缓存。
 *
 * 录制数据不变，同一 (通道, 时间窗, 路径, 过滤) 的结果永远相同。面板会因各种原因重查——数据源
 * 换身份（按块懒加载的取回通知）、pack 就位后的重挂载——没有记忆的话每次都重新取页、重新解码；
 * 窗口比内存预算大时之前的页已被回收，等于整个窗口再下载一遍。
 *
 * 上限按字符数（结果是小对象的 JSON 文本，一条典型曲线几 KB 到 1 MB）。
 */
export class SeriesMemo {
  private inflight = new Map<string, Promise<string>>();
  private done = new Map<string, string>();
  private chars = 0;

  constructor(private maxChars = 16_000_000) {}

  /** 换包时清空（结果只对当时的包实例成立）。 */
  clear(): void {
    this.inflight.clear();
    this.done.clear();
    this.chars = 0;
  }

  /** 已算完的结果（同步可取）；没有返回 undefined。 */
  lookup(key: string): string | undefined {
    const hit = this.done.get(key);
    if (hit !== undefined) {
      this.done.delete(key);
      this.done.set(key, hit); // 最近使用放最后（淘汰从最久未用开始）
    }
    return hit;
  }

  remember(key: string, json: string): void {
    if (json.length > this.maxChars) return;
    if (!this.done.has(key)) this.chars += json.length;
    this.done.set(key, json);
    for (const [k, v] of this.done) {
      if (this.chars <= this.maxChars) break;
      this.done.delete(k);
      this.chars -= v.length;
    }
  }

  /** 跑一个查询：已算完直接给结果，在途的共享同一个 Promise。query 拒绝时不缓存。 */
  run(key: string, query: () => Promise<string>): Promise<string> {
    const hit = this.lookup(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let pr = this.inflight.get(key);
    if (!pr) {
      pr = query()
        .then((json) => {
          this.remember(key, json);
          return json;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pr);
    }
    return pr;
  }
}
