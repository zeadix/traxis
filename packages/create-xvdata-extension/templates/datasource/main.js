/**
 * 数据源扩展：把一个 CSV 文件（第一列表头是时间，单位秒）变成可回放的数据源。
 *
 * 地址栏里输入 `csv:<文件的地址>`（或任何以 .csv 结尾的地址），宿主先 probe、再 open；
 * 这里把每一行推给宿主（publishMessage），推完调 finishSource，宿主就把它当成一个包来用。
 * 要联网，所以清单里声明了 network，并在 hosts 里写明能连的地址。
 */
const b64 = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** CSV 的一行：支持引号包起来的字段（里面可以有逗号） */
const splitRow = (line) => {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
};

xvdata.registerDataSource("csv", {
  probe: (url) => /^csv:/i.test(url) || /\.csv(\?.*)?$/i.test(url),
  open: async (url) => {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`下载失败：HTTP ${resp.status}`);
    const text = await resp.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) throw new Error("CSV 里没有数据行");
    const header = splitRow(lines[0]);
    const tCol = header.findIndex((h) => /^(t|time|timestamp|stamp)$/i.test(h));
    if (tCol < 0) throw new Error(`CSV 的第一行要有时间列（t / time / timestamp / stamp）：${header.join(", ")}`);
    const topic = `/csv/${header.filter((_, i) => i !== tCol).join("_") || "row"}`.replace(/[^\w/]+/g, "_");
    let n = 0;
    for (const line of lines.slice(1)) {
      const cells = splitRow(line);
      if (cells.length !== header.length) continue;
      const row = {};
      header.forEach((h, i) => {
        if (i === tCol) return;
        const v = Number(cells[i]);
        row[h] = cells[i] !== "" && Number.isFinite(v) ? v : cells[i];
      });
      const t = Number(cells[tCol]);
      if (!Number.isFinite(t)) continue;
      // 时间早于上一条的会被宿主丢掉：CSV 按时间列排好序再来
      await xvdata.publishMessage({ topic, schemaName: "json", encoding: "json", logTimeNs: Math.round(t * 1e9), base64: b64(row) });
      n += 1;
    }
    await xvdata.finishSource();
    await xvdata.log(`csv-source：${n} 行 → ${topic}`);
  },
});
