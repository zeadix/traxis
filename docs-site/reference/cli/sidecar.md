# xvdata sidecar

The files that travel with a package — annotations, layouts, robot models: list them, get one, put one in, remove one. Only the end of the file is rewritten.

```sh
xvdata sidecar <pkg.xvp> <list|get|set|rm> …
```

## Subcommands

| Usage | Description |
| --- | --- |
| `xvdata sidecar list` | List every entry |
| `xvdata sidecar get &lt;name&gt; [-o &lt;out&gt;]` | Fetch one entry |
| `xvdata sidecar set &lt;name&gt;=&lt;file&gt; …` | Store a file (an entry with the same name is replaced) |
| `xvdata sidecar rm &lt;name&gt; …` | Remove entries |

## Options

| Option | Description |
| --- | --- |
| `-o,  --output &lt;out&gt;` | With `get`, the file to write to (default: standard output) |
