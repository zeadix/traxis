# xvdata convert

MCAP、ROS 1 的 .bag、ROS 2 的 .db3 都能转。默认只转结构化数据（压缩图片原样保留）。

```sh
xvdata convert <in.mcap|.bag|.db3> -o <out-dir>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `-o,  --output &lt;out-dir&gt;` | 输出目录（必需） |
| ` --format &lt;dir \| bundle \| both&gt;` | 目录包、单文件 .xvp，或两者都要（默认 dir） |
| `--force` | 输出目录已有内容时覆盖 |
| ` --compression &lt;fast \| balanced \| compact&gt;` | 无损块压缩档位（默认 balanced），不会开启视频转码 |
| `--video` | 开启视频转码：相机话题编码成 HEVC / H.264 视频轨（需要 ffmpeg） |
| ` --ffmpeg &lt;ffmpeg路径&gt;` | ffmpeg 可执行文件（默认在 PATH 上找；也可以用环境变量 XV_FFMPEG） |
| ` --profile &lt;archival \| standard \| bandwidth \| tiny&gt;` | 码率档位（默认 standard）；下面的显式参数优先 |
| ` --codec &lt;hevc \| avc&gt;` | 视频编码（默认 hevc）；别名 --video-codec |
| ` --crf &lt;N&gt;` | 质量：0 无损，越小越清晰、体积越大 |
| ` --preset &lt;P&gt;` | 编码器 preset（如 medium / fast / slow） |
| ` --max-width &lt;N&gt;` | 输出画面的最大宽度（像素，等比缩放）；0 = 不限 |
| ` --gop &lt;SEC&gt;` | 两个关键帧之间的秒数（默认 2） |
| ` --jpeg-policy &lt;keep \| transcode&gt;` | JPEG 图片原样保留（默认）或解码后重编码进视频轨 |
