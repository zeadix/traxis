# xvdata serve

Serves a package directory to the web viewer: byte ranges, CORS headers and an optional weak-network simulation. It listens on localhost (127.0.0.1) only.

```sh
xvdata serve <dir>
```

## Options

| Option | Description |
| --- | --- |
| `-p,  --port &lt;N&gt;` | Port to listen on (default 8080) |
| ` --delay-ms &lt;N&gt;` | Extra delay added to every request (weak-network simulation) |
| ` --bandwidth &lt;KB/s&gt;` | Bandwidth cap (weak-network simulation); alias `--bw` |
