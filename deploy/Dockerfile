# xvdata 网页查看器的静态部署镜像：nginx + 构建好的 dist。
#
# 构建上下文是仓库根，dist 要先在外面构建好（只带公开样例；见 apps/web/scripts/check-dist.mjs）：
#   (cd apps/web && pnpm build)
#   docker build -f deploy/Dockerfile -t xvdata-web .
#   docker run --rm -p 8080:80 -v "$PWD/deploy/packages:/packages:ro" xvdata-web
# 自己的包放进 deploy/packages/，在页面里填 http://<主机>:8080/packages/<包名>（见 deploy/README.md）。
FROM nginx:stable-alpine

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/xvdata-headers.conf /etc/nginx/xvdata-headers.conf
COPY apps/web/dist /usr/share/nginx/html
# 自己的包从这个目录出（compose 挂载 deploy/packages/）；镜像里先放一个空的
RUN mkdir -p /packages
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
