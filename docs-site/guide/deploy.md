# Self-hosting the viewer

The web viewer is a static site. Serve `apps/web/dist` with any static file server that meets three requirements, and put packages wherever the viewer can fetch them.

## What the server has to do

| Requirement | Why |
| --- | --- |
| Byte ranges: a `Range` request gets `206` with `Content-Range` | Packages are fetched block by block, and a single-file `.xvp` is read through its zip directory. |
| `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` | Keep the viewer ready for multi-threaded WebAssembly. It works without them; future releases use them. |
| Cache headers on `206` responses | Browsers then keep the blocks they fetched. |

Three things break it:

- **Compressing `.bin` and `.xvp` responses on the fly.** The viewer asks for byte offsets of the uncompressed file. Turn off gzip for them, and turn off a CDN's "smart compression" too.
- **Answering a missing file with the viewer's `index.html`.** Many static servers do this for unknown paths. Inside a package directory a missing file must be a `404`: the viewer probes for optional sidecars, and an HTML page in place of data is reported as a broken package.
- **Rewriting ranges.** A CDN that answers a range request with the whole file makes the viewer fall back to downloading whole packs.

## Docker image

```sh
(cd apps/web && pnpm build)                 # dist only contains the public samples
docker build -f deploy/Dockerfile -t xvdata-web .
docker run --rm -p 8080:80 -v "$PWD/deploy/packages:/packages:ro" xvdata-web
```

Or with compose: `docker compose -f deploy/docker-compose.yml up -d`.

Put packages in `deploy/packages/`: a folder package `<name>/` or a single-file `<name>.xvp`. Open them in the viewer at `http://<host>:8080/packages/<name>`. The folder is mounted read-only and is ignored by git.

To serve your own recordings from the image itself instead of a mount, copy them into `apps/web/dist` before building. Never commit them, and keep in mind that `pnpm build` replaces `dist/`.

## Packages on another origin

Serve packages with CORS headers. `Range` is a CORS-safelisted request header in current browsers, so no preflight is needed. The minimum is:

```
Access-Control-Allow-Origin: <viewer origin, or *>
Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length
Cross-Origin-Resource-Policy: cross-origin
```

The response body must be the raw bytes: no transparent compression and no HTML fallback for missing files.

For local packages you can skip HTTP altogether: open a folder with **Open local folder**, drop a folder package, a `.mcap` or a `.bag` on the window, or use the desktop app.

## Precompressed indexes

`xvdata precompress <dir>` writes `index.bin.gz` next to each index so that opening a package transfers less. nginx cannot combine any compression with byte ranges: with dynamic `gzip` a `Range` request gets a `200` with the whole compressed body, and with `gzip_static` the range is applied to the compressed bytes. `deploy/nginx.conf` therefore sends the precompressed file only to requests **without** a `Range` header and routes range requests through an internal location with compression off. Keep that structure if you edit the file; `deploy/smoke.mjs` checks both paths.

## Behind a CDN

- **Cache keys**: include the full path and query string. Package paths are unique per recording.
- **`index.html`**: do not cache it at the edge, since it names the hashed assets; cache `/assets/*` forever.
- **Range requests**: pass `Range` through and return `206` with `Content-Range` unmodified.
- **Compression**: disable body compression for `.bin`, `.xvp`, `.mcap`, `.bag` and `.db3`.
- **Headers**: forward COOP and COEP unchanged.
- **Large bundles**: a single-file `.xvp` can be several gigabytes. Check the CDN's size limit, and that it does not buffer whole files before answering a range request.

## After deploying

```
node deploy/smoke.mjs --image <image>       # headers, ranges, precompressed + range, then the public e2e
```

Needs Docker and Playwright's Chromium (`pnpm exec playwright install chromium` in `apps/web`). For a server you did not build from this repository, two checks cover most mistakes:

```sh
curl -sI https://viewer.example/ | grep -i cross-origin-          # two headers
curl -s -o /dev/null -w "%{http_code}\n" -H "Range: bytes=0-99" \
  https://viewer.example/ros-samples/misc-ros2/index.bin          # 206
```

Then open the viewer, load a sample under `ros-samples/`, play a video track and scrub.


## Object storage (S3-compatible)

The viewer can open packages straight from S3-compatible storage (AWS S3, MinIO, Garage…). Type an address of the form

```
s3://bucket/path/to/package?region=us-east-1&ak=AKIA…&sk=secret&endpoint=http://minio.internal:9000
```

into the source field. `endpoint` is optional (omit for AWS) and is how you point at MinIO-style servers. Credentials stay in page memory until reload. Use the token parameter for temporary credentials. Keep URLs containing secrets private. For anonymous (public-read) buckets drop `ak`/`sk` entirely and the viewer sends plain requests.

Requirements on the bucket:

- **CORS**: allow `GET`/`HEAD`/`OPTIONS` from the viewer's origin, with `Access-Control-Allow-Headers: range, authorization, x-amz-content-sha256, x-amz-date, x-amz-security-token` and `Access-Control-Expose-Headers: content-range, content-length, accept-ranges`.
- **Cache headers**: objects are immutable once written — `Cache-Control: public, max-age=31536000, immutable` keeps repeat visits off the wire.
- **Byte ranges** must be honoured (`Accept-Ranges: bytes`); the viewer reads by block and by group of pictures.

Notes: video tracks play through the frame worker, which signs its own requests with the same stored credentials; sessions store only the credentials you typed. The SDK (`xvdata.open`) reads local files and does not go through S3.
