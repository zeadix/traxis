# create-xvdata-extension

Scaffold an extension for the [traxis](../../README.md) viewer.

```sh
npm create xvdata-extension@latest my-ext                 # a panel (default)
npm create xvdata-extension@latest my-ext -- --template datasource
```

All templates target API 3 and include `api3.d.ts`. Older engine declarations are rejected when packaging or installing an extension.

Templates: `panel`, `datasource`, `theme`, `layer`, `workbench`, `channel-inspector`, `origin-marker`. The generated project has a `manifest.json`,
an entry module `main.js` and a dependency-free `pack.mjs`: `node pack.mjs` writes
`dist/<name>-<version>.xvext`, which you install in the viewer under **Tools → Extensions**
(or load for one session with `?ext=<url>`). The same templates build the extensions in the
official registry (`node registry/build.mjs` at the repository root).

For API 3, run `node packages/create-xvdata-extension/index.mjs my-lab --template workbench`
from the repository root. The project includes `api3.d.ts` for the sandbox global `xvdata`.
The example opens `lab:wave` and local `.labdata` files containing a JSON array of numbers.
Change the source ID and suffix if you install it alongside Signal Lab.

No dependencies; Node 18 or later.
