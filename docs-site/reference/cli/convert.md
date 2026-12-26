# xvdata convert

MCAP, ROS 1 `.bag` and ROS 2 `.db3` recordings are all accepted. Only structured data is converted by default; compressed images are kept as they are.

```sh
xvdata convert <in.mcap|.bag|.db3> -o <out-dir>
```

## Options

| Option | Description |
| --- | --- |
| `-o,  --output &lt;out-dir&gt;` | Output directory (required) |
| ` --format &lt;dir \| bundle \| both&gt;` | A folder package, a single-file `.xvp`, or both (default `dir`) |
| `--force` | Overwrite the output directory when it already has content |
| ` --compression &lt;fast \| balanced \| compact&gt;` | Lossless block compression (default `balanced`). This option keeps video transcoding off unless requested. |
| `--video` | Transcode video: camera topics are encoded into HEVC / H.264 video tracks (needs ffmpeg) |
| ` --ffmpeg &lt;path&gt;` | The ffmpeg executable (found on `PATH` by default; the `XV_FFMPEG` environment variable works as well) |
| ` --profile &lt;archival \| standard \| bandwidth \| tiny&gt;` | Rate profile (default `standard`); the explicit options below take precedence |
| ` --codec &lt;hevc \| avc&gt;` | Video codec (default `hevc`); alias `--video-codec` |
| ` --crf &lt;N&gt;` | Quality: 0 is lossless; lower means sharper and larger |
| ` --preset &lt;P&gt;` | Encoder preset (for example `medium`, `fast`, `slow`) |
| ` --max-width &lt;N&gt;` | Maximum output width in pixels, scaled proportionally; 0 means no limit |
| ` --gop &lt;SEC&gt;` | Seconds between two keyframes (default 2) |
| ` --jpeg-policy &lt;keep \| transcode&gt;` | Keep JPEG images as they are (default), or decode and re-encode them into the video track |
