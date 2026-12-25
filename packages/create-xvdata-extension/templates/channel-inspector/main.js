// Decode only the selected channel. Escape all data through textContent.
function pretty(bytes) {
  const text = new TextDecoder().decode(bytes);
  try { return JSON.stringify(JSON.parse(text), null, 2); }
  catch { return text; }
}

xvdata.registerTransform("pretty-json", {
  transform(base64) {
    const input = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
    const text = new TextDecoder().decode(input);
    try { JSON.parse(text); } catch { return base64; }
    const bytes = new TextEncoder().encode(pretty(input));
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i+8192));
    return btoa(binary);
  },
});

xvdata.registerPanel("example-channel", {
  mount(el, ctx) {
    el.innerHTML = `
      <style>
        .inspector { height:100%;box-sizing:border-box;padding:10px;display:flex;flex-direction:column;gap:8px }
        .inspector div { display:flex;align-items:center;gap:8px;flex-wrap:wrap }
        .inspector pre { flex:1;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:0 }
        .inspector :is(input,button) { font:inherit;color:inherit;background:var(--xv-bg-elevated);
          border:1px solid var(--xv-border);border-radius:4px;min-height:24px;box-sizing:border-box }
        .inspector input { min-width:60px;flex:1 }
        .inspector button { cursor:pointer }
        .inspector span { color:var(--xv-text-mid);font-variant-numeric:tabular-nums }
      </style>
      <section class="inspector">
        <div><input list="channels" type="search"><datalist id="channels"></datalist><span role="status"></span></div>
        <pre></pre>
        <div><button disabled></button><span id="elapsed"></span></div>
      </section>`;
    const input = el.querySelector("input");
    const options = el.querySelector("datalist");
    const button = el.querySelector("button");
    const body = el.querySelector("pre");
    const status = el.querySelector("[role=status]");
    const elapsed = el.querySelector("#elapsed");
    const label = (zh, en) => xvdata.locale === "zh" ? zh : en;
    let channels = [], start, time = 0, generation = 0, request = 0;
    function draw() {
      input.setAttribute("aria-label", label("话题", "Topic"));
      button.textContent = label("回到打开时刻", "Seek to opening time");
      elapsed.textContent = start == null ? "—" : ((time - start) / 1e9).toFixed(2) + " s";
    }
    async function update() {
      draw();
      const id = ++request;
      const query = input.value.trim().toLowerCase();
      const channel = channels.find(c => c.topic.toLowerCase() === query)
        ?? (query && channels.find(c => c.topic.toLowerCase().includes(query)));
      if (!channel) {
        body.textContent = "";
        status.textContent = label("没有匹配的话题", "No matching topic");
        return;
      }
      let bytes;
      try {
        bytes = await xvdata.bytes(channel.id, time);
      } catch {
        if (id !== request) return;
        status.textContent = label("无法读取该通道的原始消息", "Raw data unavailable for this channel");
        body.textContent = "";
        return;
      }
      if (id !== request) return;
      status.textContent = bytes ? bytes.byteLength + " B" : label("暂无消息", "No message");
      body.textContent = bytes ? pretty(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536))).slice(0, 4000) : "";
    }
    async function load() {
      const current = ++generation;
      ++request;
      input.disabled = button.disabled = true;
      channels = [];
      body.textContent = status.textContent = "";
      const [rows, state] = await Promise.all([xvdata.channels(), xvdata.playbackState()]);
      if (current !== generation) return;
      channels = rows;
      time = start = state.timeNs;
      options.replaceChildren(...channels.map(c => new Option(c.topic, c.topic)));
      if (!channels.some(c => c.topic === input.value)) input.value = (channels.find(c => c.encoding === "json") ?? channels[0])?.topic ?? "";
      input.disabled = button.disabled = channels.length === 0;
      await update();
    }
    input.oninput = update;
    button.onclick = () => xvdata.seek(start);
    const off = [ctx.onEvent("source", load), ctx.onEvent("locale", update),
      ctx.onEvent("time", state => { time = state.timeNs; void update(); })];
    draw();
    void load();
    return () => { ++generation; ++request; off.forEach(stop => stop()); };
  },
});
