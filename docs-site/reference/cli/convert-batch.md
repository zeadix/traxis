# xvdata convert-batch

Each `.mcap`, `.bag` and `.db3` in the input directory becomes a package of the same name under the output directory, several at a time; ones that were already converted are skipped.

```sh
xvdata convert-batch <in-dir> -o <out-dir>
```

## Options

| Option | Description |
| --- | --- |
| `-o,  --output &lt;out-dir&gt;` | Output directory (required) |
| ` --jobs &lt;N&gt;` | Number of parallel jobs (default: the number of CPU cores) |
| `--force` | Convert again even if already converted |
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
