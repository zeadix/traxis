// API 3 demo. No external dependencies or network requests.
const api = xvdata;
const encode = value => btoa(JSON.stringify(value));
api.registerDataSource("lab", {
  async open(url, file) {
    if (!file && url !== "wave") throw Error("Expected lab:wave");
    const values = file
      ? JSON.parse(await file.text())
      : await api.runWorker(n => Array.from({ length: n }, (_, i) => Math.sin(i / 20)), 301);
    if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) throw Error("Expected numeric JSON array");
    for (const [i, value] of values.entries()) {
      await api.publishMessage({ topic: "/lab/value", encoding: "json", schemaName: "json",
        logTimeNs: i * 100000000, base64: encode({ value }) });
    }
    await api.finishSource();
  }
});
api.registerCommand("count", async () => ({message: (await api.channels()).length + (api.locale==="zh"?" 个通道":" channels")}));
api.registerCommand("monitor", () => ({panel:"signal"}));
api.registerCommand("report", async () => ({download:JSON.stringify(await api.channels(),null,2)}));
api.registerDecoder("read", base64 => encode({ ...JSON.parse(atob(base64)), unit:"V" }));
api.registerDerivedTopic("squared", ({base64}) => ({squared: JSON.parse(atob(base64)).value ** 2}));
api.registerOverlay("quarters", () => api.settings.markers==="false"?[]:[.25,.5,.75].map(x=>({x,y:0,series:3})));
for (const panel of ["summary","signal"]) {
  api.registerPanel(panel, {
    mount(body, ctx) {
      const heading=document.createElement("strong");
      const out=document.createElement("pre");
      body.style.cssText="box-sizing:border-box;padding:12px;overflow:auto";
      out.style.cssText="font:inherit;white-space:pre-wrap;overflow-wrap:anywhere";
      heading.style.color="var(--xv-accent)";
      body.append(heading,out);
      let channels=[],time=0;
      function draw(){
        const zh=api.locale==="zh";
        heading.textContent=panel==="signal" ? api.settings.caption : channels.length+(zh?" 个通道":" channels");
        out.textContent=panel==="summary"?channels.map(c=>c.topic).join("\n"):(time/1e9).toFixed(3)+" s";
      }
      async function load(){
        channels=await api.channels();
        time=(await api.playbackState()).timeNs;
        draw();
      }
      const offs=[ctx.onEvent("locale",draw),ctx.onEvent("settings",draw),ctx.onEvent("source",load),
        ctx.onEvent("time",event=>{time=event.timeNs;if(panel==="signal")draw();})];
      void load();
      return ()=>offs.forEach(off=>off());
    }
  });
}
