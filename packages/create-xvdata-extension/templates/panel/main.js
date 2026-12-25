/**
 * 最小的面板扩展：显示播放头时刻和一条数值通道的最新值，带「播放 / 暂停」与「回到开头」。
 *
 * 这段代码跑在沙箱里（一个不透明源的 iframe），拿到的 `xvdata` 是 API v3：
 * 所有数据访问都经 postMessage 到宿主，每个方法对应清单里的一条能力。
 */
const fmt = (tNs) => {
  const s = tNs / 1e9;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
};
const b64 = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

xvdata.registerPanel("clock", {
  mount(body, ctx) {
    body.innerHTML = `
      <div class="root">
        <div class="time">–:––.––</div>
        <div class="value">等待数据…</div>
        <div class="row">
          <button type="button" data-act="toggle">播放</button>
          <button type="button" data-act="home">回到开头</button>
        </div>
        <label class="pick">通道 <select data-act="channel"></select></label>
      </div>
    `;
    const style = document.createElement("style");
    style.textContent = `
      .root { display: flex; flex-direction: column; gap: 8px; padding: 12px; box-sizing: border-box; height: 100%; }
      .time { font: 600 28px/1.1 var(--xv-font-mono, monospace); color: var(--xv-accent, #4f9cf9); font-variant-numeric: tabular-nums; }
      .value { color: var(--xv-text-mid, #888); }
      .row { display: flex; gap: 8px; }
      button { font: inherit; color: inherit; background: var(--xv-bg-elevated, #222); border: 1px solid var(--xv-border, #444); border-radius: var(--xv-radius-sm, 4px); padding: 4px 10px; cursor: pointer; }
      button:hover { background: var(--xv-bg-hover, #2a2a2a); }
      .pick { font-size: var(--xv-font-size-xs, 12px); color: var(--xv-text-dim, #999); }
      select { font: inherit; color: inherit; background: var(--xv-bg-elevated, #222); border: 1px solid var(--xv-border, #444); border-radius: var(--xv-radius-sm, 4px); max-width: 100%; }
    `;
    body.appendChild(style);
    const root = body.querySelector(".root");
    const timeEl = root.querySelector(".time");
    const valueEl = root.querySelector(".value");
    const toggle = root.querySelector('[data-act="toggle"]');
    const select = root.querySelector('[data-act="channel"]');

    let range = null;
    let watched = null; // { id, topic, path }
    let playing = false;

    const drawTime = (tNs) => {
      if (!range || !range.endNs) return;
      timeEl.textContent = fmt(tNs - range.startNs);
    };
    const drawToggle = () => {
      toggle.textContent = playing ? "暂停" : "播放";
    };

    // 数值通道：从通道表里挑带推荐面板 plot 的，列出它们各自的数值路径（取最新一条消息的数值叶子）
    const loadChannels = async () => {
      const channels = await xvdata.channels();
      select.replaceChildren();
      for (const c of channels) {
        if (c.recommendedPanel !== "plot") continue;
        const opt = document.createElement("option");
        opt.value = String(c.id);
        opt.textContent = c.topic;
        select.appendChild(opt);
      }
      if (select.options.length) await pickChannel();
    };
    const pickChannel = async () => {
      const id = Number(select.value);
      const channels = await xvdata.channels();
      const c = channels.find((x) => x.id === id);
      if (!c) return;
      const { endNs } = await xvdata.timeRange();
      const v = await xvdata.message(id, endNs);
      const first = v && typeof v === "object" ? Object.entries(v).find(([, x]) => typeof x === "number") : null;
      watched = { id, topic: c.topic, path: first ? first[0] : null, unit: "" };
      valueEl.textContent = watched.path ? `${watched.topic} · ${watched.path}` : `${watched.topic}：没有数值字段`;
      await xvdata.subscribe([id]);
    };

    const offs = [
      ctx.onEvent("source", () => {
        range = null;
        void loadChannels();
        // 换了数据源后重新拿时间范围（「回到开头」要用）
        void xvdata.timeRange().then((r) => {
          range = r;
          drawTime(r.startNs);
        });
      }),
      ctx.onEvent("time", ({ timeNs, playing: p }) => {
        playing = p;
        drawTime(timeNs);
        drawToggle();
      }),
      ctx.onEvent("message", ({ value }) => {
        if (!watched || !watched.path || !value || typeof value !== "object") return;
        const x = value[watched.path];
        if (typeof x === "number") valueEl.textContent = `${watched.topic} · ${watched.path} = ${x.toFixed(3)}`;
      }),
    ];

    root.addEventListener("click", async (e) => {
      const act = e.target?.dataset?.act;
      try {
        if (act === "toggle") {
          if (playing) await xvdata.pause();
          else await xvdata.play();
        } else if (act === "home") {
          if (range) await xvdata.seek(range.startNs);
        }
      } catch (err) {
        valueEl.textContent = err.code === "permission_denied" ? "没有这项能力（看清单的 permissions）" : String(err.message ?? err);
      }
    });
    select.addEventListener("change", () => void pickChannel());

    let mounted = true;
    // mount 要同步返回清理函数，所以取数的部分另起一个异步过程
    void (async () => {
      range = await xvdata.timeRange();
      // 面板打开那一刻没有 time 事件：主动问一次当前状态
      const st = await xvdata.playbackState();
      if (!mounted) return;
      playing = st.playing;
      drawTime(st.timeNs);
      drawToggle();
      await loadChannels();
    })();

    return () => {
      mounted = false;
      for (const off of offs) off();
      void xvdata.unsubscribe();
    };
  },
});
