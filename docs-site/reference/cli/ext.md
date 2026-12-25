# xvdata ext

Pack and validate viewer extension packages; list, install and remove them against a static registry. Installs go into a local directory (default ~/.xvdata/extensions), which also gets an index.json with SHA-256 hashes — serve that directory with any static server and the viewer can use it as a registry.

```sh
xvdata ext <pack|validate|list|install|remove> …
```

## Subcommands

| Usage | Description |
| --- | --- |
| `xvdata ext pack &lt;dir&gt; [-o out.xvext]` | Pack a directory into an extension package (manifest.json at its root) |
| `xvdata ext validate &lt;file.xvext&gt;` | Validate an extension package: manifest, entry file, entry names |
| `xvdata ext list [--registry url] [--dir dir]` | List the extensions in a registry (or the installed ones) |
| `xvdata ext install &lt;name\|url\|file&gt; [--registry url] [--dir dir] [--sha256 hex]` | Install: by name from a registry (sha256 verified), or from a URL / local file |
| `xvdata ext remove &lt;name&gt; [--dir dir]` | Remove an installed extension |

## Options

| Option | Description |
| --- | --- |
| `-o,  --output &lt;out&gt;` | pack: output file (default &lt;directory&gt;.xvext) |
| ` --registry &lt;url&gt;` | Registry address (a static JSON file: a local path or an http(s) URL) |
| ` --dir &lt;dir&gt;` | Extension directory (default ~/.xvdata/extensions, or $XV_EXT_DIR) |
| ` --sha256 &lt;hex&gt;` | install: verify the downloaded content against this sha256 |
