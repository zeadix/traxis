# Documentation site

VitePress site for traxis. The reference is available in English and Chinese.
Tutorials use `/guide/learn.html` in English with `/zh/`, `/de/`, `/fr/` and `/ja/` prefixes for translations.

```sh
pnpm install --frozen-lockfile           # repository root
pnpm --dir apps/web dev                  # http://localhost:5183 (terminal 1)
pnpm --filter @xvdata/docs-site dev      # http://localhost:5193 (terminal 2)
pnpm --filter @xvdata/docs-site check
pnpm --filter @xvdata/docs-site build    # docs-site/.vitepress/dist
```

## Layout

| Path | What |
| --- | --- |
| `index.md`, `guide/`, `contributing.md` | Hand-written English pages |
| `zh/` | The same pages in Chinese; every English page has a Chinese one with the same headings |
| `reference/format.md` | The English format specification, translated from `docs/format-spec.md` by hand |
| `reference/cli/`, `reference/extensions.md`, `reference/versioning.md`, `changelog.md` (and their `zh/` counterparts) | Generated — do not edit |
| `templates/` | Prose for the generated pages, with `{{placeholders}}` |
| `scripts/gen.mjs` | The generator |
| `[tutorial].paths.mjs`, `scripts/learn/` | Tutorial routes, localized exercises, checks and search data |
| `public/learn/` | Screenshots from synthetic examples, with optional language suffixes |
| `scripts/data/` | Site metadata (`site.json`) and the English text for sources that are written in Chinese (`cli-en.json`, `extensions-en.json`) |
| `.vitepress/generated/cli-nav.json` | Sidebar entries for the command pages |

## Generated pages

The viewer registry in `apps/web/portal/catalog.json` supplies panel, sample and
layout IDs. After changing it, run `node apps/web/scripts/export-portal.mjs` from
the repository root and update the corresponding entry in `scripts/learn/lessons.mjs`.
Each exercise has a concrete action and a check in Chinese, English, German,
French and Japanese. VitePress renders the routes in memory. The check verifies
that every panel has a lesson, valid sample timing, related links and translations.

Exercise links target `http://localhost:5183/` in development and `/viewer/` in
production. Override with `VITE_VIEWER_URL` for a separate deployment.

The generator takes the CLI's command table from `xvdata __commands` and the extension API from the
interface comments in `apps/web/src/extensions/protocol.ts`, so the reference cannot drift from the code:

```sh
node scripts/gen.mjs           # regenerate (runs `cargo run -p xv-cli`; or set XV_CLI to a binary)
node scripts/gen.mjs --check   # fail if committed files are out of date — this is what CI runs
```

It also fails when

- a Chinese string in the command table or in the interface comments has no English text in the
  translation tables;
- an English page has no Chinese counterpart, or the two have different numbers of headings;
- the English format specification has different section numbers from `docs/format-spec.md`.

After changing `docs/format-spec.md`, update `reference/format.md` and `zh/reference/format.md` is
regenerated from the source.

## Before publishing

`scripts/data/site.json` holds the repository address that the site links to. It is a placeholder
(`OWNER`) until the repository has its final address. To serve the site from a sub-path, set
`XV_DOCS_BASE` when building (the workflow sets it for GitHub Pages).
