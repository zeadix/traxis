# 自托管查看器

网页查看器是一个静态站点。用一个满足三个条件的静态文件服务器跑 `apps/web/dist` 就行，包放在查看器取得到的地方。

## 服务器要满足的条件

| 要求 | 原因 |
| --- | --- |
| 字节区间：`Range` 请求返回 `206` 和 `Content-Range` | 包按块取数，单文件 `.xvp` 靠 zip 目录读取。 |
| `Cross-Origin-Opener-Policy: same-origin` 和 `Cross-Origin-Embedder-Policy: require-corp` | 让查看器随时可以启用多线程 WebAssembly。没有这两个头也能用，之后的发布会依赖它们。 |
| `206` 响应带缓存头 | 有了缓存头，浏览器才会留下取到的块。 |

有三件事会把它弄坏：

- **对 `.bin` 和 `.xvp` 响应做即时压缩。** 查看器要的是未压缩文件的字节偏移。对这类文件关掉 gzip，CDN 的「智能压缩」也要关。
- **用查看器的 `index.html` 来答缺失的文件。** 很多静态服务器对未知路径都这么处理。包目录里缺文件必须返回 `404`：查看器会探测可选的随包文件，拿到 HTML 页面而不是数据时，会报成坏包。
- **改写区间。** 用整个文件来答区间请求的 CDN，会让查看器退回去下载整个 pack。

## Docker 镜像

```sh
(cd apps/web && pnpm build)                 # dist 里只有公开样例
docker build -f deploy/Dockerfile -t xvdata-web .
docker run --rm -p 8080:80 -v "$PWD/deploy/packages:/packages:ro" xvdata-web
```

也可以用 compose：`docker compose -f deploy/docker-compose.yml up -d`。

包放在 `deploy/packages/` 里：目录包是 `<name>/`，单文件包是 `<name>.xvp`。在查看器里用 `http://<host>:8080/packages/<name>` 打开。这个目录以只读方式挂载，git 会忽略它。

想不靠挂载、直接把录制做进镜像，就在构建前把它们拷进 `apps/web/dist`。永远不要提交它们，并且记住 `pnpm build` 会整个替换 `dist/`。

## 包放在另一个源上

包的服务要带 CORS 头。`Range` 在当前浏览器里属于 CORS 安全列表请求头，不需要预检。最少要配：

```
Access-Control-Allow-Origin: <viewer origin, or *>
Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length
Cross-Origin-Resource-Policy: cross-origin
```

响应体必须是原始字节：不要透明压缩，缺文件也不要回退成 HTML。

本地包可以干脆不走 HTTP：用「打开本地目录」打开文件夹，把目录包、`.mcap` 或 `.bag` 拖进窗口，或者用桌面应用。

## 预压缩索引

`xvdata precompress <dir>` 会在每个索引旁边写一个 `index.bin.gz`，打开包时的传输量更小。nginx 没法把任何形式的压缩和字节区间配在一起：开动态 `gzip` 时，`Range` 请求拿到的是 `200` 和整个压缩后的内容；用 `gzip_static` 时，区间又作用在压缩后的字节上。所以 `deploy/nginx.conf` 只把预压缩文件发给**不带** `Range` 头的请求，区间请求则走一条关闭压缩的内部 location。改这个文件时保留这个结构；`deploy/smoke.mjs` 会检查这两条路径。

## 在 CDN 后面

- **缓存键**：带上完整路径和查询串。包路径对每段录制都是唯一的。
- **`index.html`**：不要在边缘缓存，它写着带哈希的资源文件名；`/assets/*` 永久缓存。
- **Range 请求**：`Range` 原样透传，`206` 和 `Content-Range` 原样返回。
- **压缩**：对 `.bin`、`.xvp`、`.mcap`、`.bag` 和 `.db3` 关闭正文压缩。
- **响应头**：COOP 和 COEP 原样转发。
- **大文件**：单个 `.xvp` 可能有几个 GB。确认 CDN 的大小上限，也别让它把整个文件缓冲完才答区间请求。

## 部署之后

```
node deploy/smoke.mjs --image <image>       # 先查响应头、区间、预压缩加区间，再跑公开 e2e
```

需要 Docker 和 Playwright 的 Chromium（在 `apps/web` 里跑 `pnpm exec playwright install chromium`）。对不是从这个仓库构建的服务器，两条检查能覆盖大多数错误：

```sh
curl -sI https://viewer.example/ | grep -i cross-origin-          # 两个响应头
curl -s -o /dev/null -w "%{http_code}\n" -H "Range: bytes=0-99" \
  https://viewer.example/ros-samples/misc-ros2/index.bin          # 206
```

然后打开查看器，加载 `ros-samples/` 下的一个样例，播一条视频轨，再拖一拖播放头。


## 对象存储（S3 兼容）

查看器可以直接从 S3 兼容存储（AWS S3、MinIO、Garage…）打开包。在地址栏输入

```
s3://bucket/path/to/package?region=us-east-1&ak=AKIA…&sk=secret&endpoint=http://minio.internal:9000
```

`endpoint` 可省（AWS）；MinIO 一类的服务用它指过去。凭据仅保留在当前页面的内存中，支持用 token 参数传入临时令牌。刷新后需要重新提供凭据。请勿分享带密钥的地址。
公开读的桶直接去掉 `ak`/`sk`，查看器发普通请求。

桶侧要求：

- **CORS**：允许查看器来源的 `GET`/`HEAD`/`OPTIONS`，`Access-Control-Allow-Headers: range, authorization, x-amz-content-sha256, x-amz-date, x-amz-security-token`，并暴露 `Access-Control-Expose-Headers: content-range, content-length, accept-ranges`。
- **缓存头**：对象写入后不可变——`Cache-Control: public, max-age=31536000, immutable` 让重复访问不上网。
- **字节区间**必须支持（`Accept-Ranges: bytes`）：查看器按块、按图像组取数。

说明：视频轨的帧由 worker 取数，用它同一份存储的凭据签名；会话只保存你输入过的凭据。
SDK（`xvdata.open`）读本地文件，不走 S3。
