# xvdata repair

只支持本地条目完整且尾部中央目录截断的原始 XVP 单文件。拒绝已追加随包文件的多代目录和负载损坏。校验全部通过后才发布新文件，保留输入。

```sh
xvdata repair <file.xvp> -o <new.xvp>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `-o,  --output &lt;new.xvp&gt;` | 新文件路径，禁止覆盖 |
