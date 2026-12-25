# Contributing to traxis

Thanks for your interest in improving traxis. This page covers what you need to get a
development environment running, how to send changes, and what "done" means here.
By participating in this project you agree to abide by the [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting started

You need a stable Rust toolchain (with the `wasm32-unknown-unknown` target), Node 22 and pnpm 10.
The npm dependencies are installed from the repository root, where the pnpm workspace and its lock
file live.
`ffmpeg` is optional: without it, conversion still works, it just keeps compressed images as they
are instead of transcoding them into video tracks.

```sh
git clone --branch develop <your-fork-url> traxis && cd traxis
pnpm install                          # web viewer deps (the pnpm workspace lives at the repo root)
rustup target add wasm32-unknown-unknown
cargo build --release                 # the CLI: target/release/xvdata

cd apps/web && pnpm dev               # dev server on http://localhost:5183
```

To try the CLI on your own recording:

```sh
xvdata convert recording.mcap -o out --video
xvdata serve out                      # http://127.0.0.1:8080 — open it in the dev server's address bar
```

## Ground rules

- **Discuss first for big changes.** Open an issue before starting anything that touches the file
  format, a public API (Extension API 3, the postMessage API, URL parameters) or the web viewer's
  bundle size. Small fixes and additions can go straight to a pull request.
- **The format is a compatibility contract.** Readers support the current format version and the
  one before it. A change to `format/` needs an RFC in `docs/rfcs/` and updated conformance
  vectors (see `docs/versioning.md`).
- **Tests are part of the change.** Rust changes come with unit or integration tests; anything on
  the fetch path comes with an e2e; UI text goes through the dictionary (`src/i18n.ts`) — the
  `check:i18n` gate rejects hard-coded strings.
- **Wasm artefacts are committed.** If you touch anything under `crates/`, run
  `cd apps/web && pnpm build:wasm` and commit the result; `pnpm check:wasm` fails otherwise.
- **Keep licence files in sync.** After changing a dependency or the root `LICENSE`, run
  `node scripts/licenses.mjs`. Include the updated dependency lists in `licenses/` and any
  changed copies of `LICENSE` in the Python SDK, viewer and extension scaffold packages.

## Before you open a pull request

```sh
cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo deny check     # licences and security advisories of the dependency tree
node scripts/licenses.mjs --check   # licenses/ matches Cargo.lock and the pnpm lockfile

cd apps/web
pnpm exec tsc -b && pnpm test:unit
pnpm check:i18n && pnpm check:tokens && pnpm check:contrast && pnpm check:inline
pnpm check:wasm
pnpm e2e:all          # browser suites: dev server on :5183 + Playwright's Chromium
pnpm build && pnpm check:csp   # production build under the desktop app's Content Security Policy

cd ../..                               # the documentation site (docs-site/)
cargo build -p xv-cli && node docs-site/scripts/gen.mjs --check   # generated pages match the sources
pnpm --filter @xvdata/docs-site build                            # English and Chinese; dead links fail
```

The documentation site commits its generated pages: the command-line reference comes from the
CLI's command table (`xvdata __commands`), the extension API from the interface comments in
`apps/web/src/extensions/protocol.ts`, and both need their English text in `docs-site/scripts/data/*.json`.
After changing those sources, run `pnpm --filter @xvdata/docs-site gen` and commit the result. Pages
exist in English and Chinese; `--check` also fails when a page is missing in one language or the
two have different headings.

The e2e suites run on the synthetic samples that are in the repository (`public/samples/drive` and
`public/ros-samples`); none of them needs a real recording. Two things are not checked out: the
one-hour sample `drive-long-1h` (`tests/synth/make-long.sh` builds it — it needs Python with
`rosbags`, `mcap` and `numpy`, `ffmpeg` and `xv-cli`) and the single-file variant of `drive`, which
`bundle-sparse.mjs` builds from the directory package when it starts. `pnpm e2e:all` skips a suite
when a sample it needs is missing and says which one; `pnpm e2e:list` shows which suite needs what.
The public CI runs everything except the long-sample suite and fails when any other sample is
missing (`XV_E2E_REQUIRE_ALL=1`); the nightly workflow adds the long sample, the one-hour stability
run and the performance gate. To see the public CI's view on a machine that does have the long
sample:

```sh
XV_E2E_ASSUME_MISSING=drive-long-1h pnpm e2e:all
```

`precompress.mjs` and `open-bench.mjs` build the CLI and run `xvdata serve` and `xvdata precompress`
against the viewer; they skip, with a message, when there is no Rust toolchain.

Run the suites that touch what you changed even if you skip the full set. Performance-sensitive
changes to playback or fetching should also run `pnpm perf:gate`. After a `pnpm build`, changes to
`deploy/` or to how packages are fetched should run `node deploy/smoke.mjs`: it builds the Docker
image and runs the public e2e suites against nginx, which answers `404` for files a package does
not have (the dev server answers with the app's `index.html` instead).

Start from `develop` and target `develop` in your pull request. Describe the user-visible change,
link the issue it closes, and say how it was verified (which suites, on which data). Keep commits
focused. A squashed history is fine.

Maintainers merge `develop` into `main` only for a release, after all checks pass on the
candidate commit. Wait for all checks on `main` to pass before tagging that exact commit.

## Developer Certificate of Origin

This project uses the [DCO](https://developercertificate.org/). By signing off on each commit
you certify that you wrote the change or have the right to submit it under the project's
[MIT License](LICENSE).

```sh
git commit -s -m "feat(cli): add …"
```

This appends `Signed-off-by: Your Name <you@example.com>`. Pull requests need a sign-off on
every commit. Use `git rebase --signoff origin/develop` on your own topic branch to add missing sign-offs.

## Commit messages

`type(scope): summary`, with an imperative summary of roughly 50 characters and a body when the
change needs explaining. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`,
`chore`. The scope is the area (`cli`, `convert`, `web`, `wasm`, `format`, …).

Summaries may be in Chinese or English. The project started out in Chinese and its history uses
the full-width colon (`feat(web)：概要`); either form is fine, just keep the `type(scope)` prefix
so the changelog can be generated from the log.

## Reporting issues

- **Bugs:** use the bug report template. Include the `xvdata --version` output, the command you
  ran, what happened and what you expected. If a specific recording triggers it, a minimal file
  (or the `xvdata inspect` output) helps a lot.
- **Security:** please do not open a public issue. See [SECURITY.md](SECURITY.md).
- **Questions and ideas:** the discussion / question template is the right place.
