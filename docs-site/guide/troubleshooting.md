# Troubleshooting

## The viewer cannot open a package

The viewer shows the cause and a suggestion on the error. These are the causes it distinguishes:

| What it says | Why | What to do |
| --- | --- | --- |
| Package not found (HTTP 404 or 410) | The address is wrong, or the file is not under the server's root. | A folder package address points at the directory that holds `index.bin`; a single-file package address points at the `.xvp` file. |
| The address did not return an XVP package | The server answered with a web page instead of the index. Static servers that fall back to `index.html` for unknown paths do this. | Serve package directories with a `404` for missing files: `xvdata serve`, or `try_files $uri =404` in nginx. |
| Cannot reach the data server | The server is not running, the port is wrong, or the page and the package are on different origins and the server sends no CORS headers. | Check the address and the port. For another origin the server needs `Access-Control-Allow-Origin` and must expose `Content-Range`. |
| The page is served over HTTPS but the package address is HTTP | Browsers block this mixed content. | Serve the package over HTTPS as well, or open the page over HTTP. |
| The server refused the request (HTTP 401 or 403) | The address needs a login or a permission. | Open it in the browser to authenticate first, or use an address that needs none. |
| The requested byte range is beyond the end of the file (HTTP 416) | The package was converted again and the viewer is using an index it cached earlier. | Clear the site's cache and reload. |
| The server does not support byte-range requests | It works, but whole packs are downloaded. | Enable `Range` on the server, or use `xvdata serve`. |

::: tip
`xvdata serve <dir>` is the quickest way to rule out the server. It serves byte ranges and CORS headers on `http://127.0.0.1:8080`. If a package opens there and not from your server, the difference is in the server's configuration.
:::

## Video

**A video panel says the package's video is HEVC, which this browser cannot decode.** The machine's browser has no HEVC decoder. Either open the package in a browser that has one, or convert with H.264:

```sh
xvdata convert recording.mcap -o out --video --codec avc
```

**A video panel says WebCodecs is not supported.** Use a current Chrome or Edge.

**Video data could not be decoded.** The recording may be incomplete, or the codec is not supported. Convert the package again; if it persists, check that ffmpeg is a complete build (`ffmpeg -encoders` lists `libx265`).

**Playback stutters.** Open the browser console: every frame longer than 120 ms is reported with its hot spots. Then see [Performance](/guide/performance#what-you-can-tune).

## Conversion

**The conversion fails and names ffmpeg.** Video transcoding needs ffmpeg, which is not bundled. Install it and make sure it is on `PATH`, or point at it with `--ffmpeg <path>`, the `XV_FFMPEG` environment variable, or the path field of the desktop app's batch conversion panel. A conversion that does not transcode video does not need ffmpeg.

**Output directory already has a package.** `xvdata convert` refuses to overwrite a finished package. Choose another directory or pass `--force`.

**`xvdata validate` complains about a `.gz` file.** A precompressed index no longer matches the file next to it. Run `xvdata precompress <dir> --force`.

## Serving

**Ranges come back as `200` with the whole file.** Something between the viewer and the files compresses package responses: nginx's `gzip`, or a CDN's automatic compression. Turn it off for `.bin` and `.xvp`. With `gzip_static`, ranges are applied to the compressed bytes, which is just as wrong; [Self-hosting](/guide/deploy#precompressed-indexes) has the configuration that works.

**It is slow although the link is fast.** A `206` response without cache headers makes the browser fetch the same blocks again. Send `Cache-Control` on `206` responses.

## Desktop app

**The AppImage does not start on Linux.** It needs FUSE. Install `libfuse2`, or extract it with `./traxis_*.AppImage --appimage-extract` and run the binary from the extracted directory.

**The `.deb` does not install.** It depends on `libwebkit2gtk-4.1-0` and `libgtk-3-0`.

**Double-clicking a file does not open the app on Linux.** The app registers its file types for the current user the first time it starts. Start it once; `xdg-mime query filetype something.xvp` should then answer `application/x-xvdata-package`. The types are `.xvp`, `.mcap`, `.bag` and `.db3`.

**macOS says the app cannot be opened.** Until the app is signed and notarised, allow it in System Settings under Privacy & Security.

## Reporting a problem

Open an issue with the output of `xvdata --version`, what you did, what happened and what you expected. If one recording triggers it, `xvdata inspect <package>` output helps; do not attach the recording unless it is yours to share. Security problems are reported privately, as described in `SECURITY.md` in the repository, not through a public issue.
