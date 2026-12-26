# xvdata validate

结构引用不越界、时间单调、逐块 CRC；precompress 生成的 .gz 邻居一并核对。

```sh
xvdata validate <pkg-dir|pkg.xvp> [--source recording]
```

## 选项

| 选项 | 说明 |
| --- | --- |
| ` --source &lt;recording&gt;` | 逐字节核对原录制 SHA-256 |
| ` --conformance &lt;dir&gt;` | 不校验单个包，改为跑目录里的格式一致性向量（第三方实现照着自测） |
