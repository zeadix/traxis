# Self-hosting the web viewer

The viewer is a static site. Serve `apps/web/dist` with any static file server that meets the
three requirements below, and put packages wherever the viewer can fetch them.

## Requirements on the server

| Requirement | Why | nginx |
| --- | --- | --- |
| Byte ranges (`Range` → `206` + `Content-Range`) | packages are fetched block by block and a single-file `.xvp` bundle is read through its zip central directory | built in for static files |
| `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp` | multi-threaded WebAssembly / `SharedArrayBuffer` | `deploy/xvdata-headers.conf` |
| Cache headers on `206` responses | browsers then keep the fetched pages | `add_header Cache-Control … always` |

Do not gzip `.bin` / `.xvp` responses dynamically and turn off a CDN's "smart compression" for
them: the viewer asks for byte offsets of the *uncompressed* file. Precompressed index files
(`xvdata precompress`) need one more rule — see [Precompressed index files](#precompressed-index-files).

## Docker image

```
(cd apps/web && pnpm build)                 # dist only contains the public samples
docker build -f deploy/Dockerfile -t xvdata-web .
docker run --rm -p 8080:80 -v "$PWD/deploy/packages:/packages:ro" xvdata-web
```

With compose:

```
docker compose -f deploy/docker-compose.yml up -d
```

Put packages in `deploy/packages/` (a folder package `<name>/` or a single-file `<name>.xvp`) and
open `http://<host>:8080/packages/<name>` in the viewer. The folder is mounted read-only and is
ignored by git.

To serve recordings of your own from the image itself instead of a mount, copy them into
`apps/web/dist` before building — but never commit them, and keep in mind that `pnpm build`
replaces `dist/` (only the public samples in `PUBLIC_IN_BUILD` are copied in).

## Packages on another origin

Serve packages with CORS headers. `Range` is a CORS-safelisted request header in current
browsers, so no preflight is needed. The `/packages/` location in `deploy/nginx.conf` shows the
minimal set:

```
Access-Control-Allow-Origin: <viewer origin, or *>
Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length
Cross-Origin-Resource-Policy: cross-origin
```

The response body must be the raw bytes — no transparent compression, no HTML fallback for
missing files inside a package directory (the viewer probes for optional sidecars; a `404` is the
right answer, and `try_files $uri =404` gives it).

Or skip HTTP for local packages altogether: drag a folder package or a `.mcap` / `.bag` into the
window, or use the desktop app, which converts `.mcap` / `.bag` / `.db3` natively.

### Precompressed index files

`xvdata precompress` writes `index.bin.gz` next to a package's index so that opening a package
transfers less. nginx cannot combine *any* compression with byte ranges: with dynamic `gzip` a
`Range` request gets a `200` with the whole compressed body, and with `gzip_static` the range is
applied to the compressed bytes (`Content-Range` reports the size of the `.gz`). `deploy/nginx.conf`
therefore sends the precompressed file only to requests **without** a `Range` header and routes
range requests through an internal location with compression off. Keep that structure if you edit
the file; `deploy/smoke.mjs` checks both paths.

## Behind a CDN

- **Cache keys**: include the full path and query string; package paths are unique per recording.
- **Do not cache `index.html`** at the edge (it names the hashed assets); cache `/assets/*`
  forever.
- **Range requests**: make sure the CDN passes `Range` through and returns `206` with
  `Content-Range` unmodified. If a CDN "normalizes" ranges or serves the full file, the viewer
  falls back to whole-file downloads and shows a notice in the status bar.
- **Compression**: disable body compression for `.bin`, `.xvp`, `.mcap`, `.bag`, `.db3` — a CDN
  that rewrites `Range` requests into a compressed full response has the same effect as nginx's
  `gzip`: the viewer falls back to downloading whole files and says so in the status bar.
- **Headers**: forward `COOP` / `COEP` unchanged, or multi-threaded decoding is off.
- **Large bundles**: a single-file `.xvp` can be several GB. Check the CDN's size limit and that
  it does not buffer whole files before answering a range request.

## Checklist after deploying

```
node deploy/smoke.mjs --image <image>       # headers, ranges, precompressed + range, then the public e2e
```

needs Docker and Playwright's Chromium (`pnpm exec playwright install chromium` in `apps/web`).
For a server you did not build with this repository, the two checks that matter most:

```
curl -sI https://viewer.example/ | grep -i cross-origin-          # two headers
curl -s -o /dev/null -w "%{http_code}\n" -H "Range: bytes=0-99" \
  https://viewer.example/ros-samples/misc-ros2/index.bin          # 206
```

Then open the viewer, load a sample under `ros-samples/`, play a video track and scrub.

The release workflow builds this image as `ghcr.io/<owner>/<repo>:<version>` (and `:latest`) on
every `v*` tag and runs `deploy/smoke.mjs` against it.
