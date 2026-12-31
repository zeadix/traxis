# Contributing to traxis

Thanks for your interest in improving traxis. This page covers what you need to get a
development environment running, how to send changes, and what "done" means here.
By participating in this project you agree to abide by the [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting started

You need a stable Rust toolchain (with the `wasm32-unknown-unknown` target), Node 22.18+ and pnpm 10.
The npm dependencies are installed from the repository root, where the pnpm workspace and its lock
file live.
`ffmpeg` is optional: without it, conversion still works, it just keeps compressed images as they
are instead of transcoding them into video tracks.

```sh
git clone --branch develop <your-fork-url> traxis && cd traxis
pnpm install --frozen-lockfile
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

## Working with recordings

Keep the original recording read-only. Convert into a new location and keep private files
outside the checkout or in `apps/web/.dev-samples/`. Use synthetic or approved public data
for tests, screenshots and demos. Keep MCAP and XVP data out of both source repositories,
including chunks, archives, encoded copies and LFS pointers. Commit generators, tests and
checksums. Run `python3 scripts/restore-fixtures.py` from the repository root to download
and verify the pinned test fixtures. It refuses to overwrite files with different contents.

Before committing, run `node scripts/check-index.mjs` to check the staged files. In a fresh
clone, `git config --local core.hooksPath .githooks` enables the same check for every commit.
If you already have a pre-commit hook, call the script from your hook instead. Keep private
workspace settings and session exports local. Add machine-specific paths to `.git/info/exclude`.
The check also covers forced additions matching those paths. Add regression cases to
`scripts/test-index.mjs` when changing the rules.

## Playback and rendering

- Keep record time, publish time, message timestamps, video PTS and the playhead distinct.
  State clock sources and units and preserve nanosecond precision. Report missing transforms,
  calibration and samples explicitly. Never fill gaps with guessed poses or zero values.
- Use one playback clock across panels. Coalesce requests for the same resource, bound caches
  and prefetch, and discard late responses after a seek, source switch or panel close.
  Test rapid seeks and verify that the last requested time wins.
- Keep expensive decoding and point processing off the UI thread where possible. Release
  video frames, bitmaps, workers and GPU buffers on failure, cancellation and unmount.
  Exercise the fallback path with hardware acceleration unavailable.
- For performance changes, report time to first frame and all views ready, per-stream update
  rates, timing drift, bytes fetched and memory. Record the device, GPU, browser, power mode,
  workload, network, cache state, layout and dataset version. Keep resolution, samples and
  assertions comparable. Identify any hardware or sustained playback cases left untested.

## Interface and panels

Use the shared controls, icons and theme tokens. Start with 24 px controls and keep keyboard
focus visible. Give icon buttons accessible names and pair color with another status cue.
Maintain at least 4.5∶1 text contrast and 3∶1 for necessary control boundaries. Check light
and dark modes across all four skins, narrow panels and long translations. Keep localized
labels and placeholders in sync across all supported languages.

For a panel change, check topic selection, defaults, layout save and restore, undo and redo,
dual-source alignment and cleanup. Check callback dependencies when changing the workspace.
Put operating instructions in [the user guides](docs-site/), setup and current limitations
in the [README](README.md), and remaining work and acceptance criteria in the
[development plan](docs/dev-plan.md).

## Before you open a pull request

```sh
node scripts/check-index.mjs && node scripts/test-index.mjs
cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo deny check     # licences and security advisories of the dependency tree
node scripts/licenses.mjs --check   # licenses/ matches Cargo.lock and the pnpm lockfile

cd apps/web
pnpm exec tsc -b && pnpm test:unit
pnpm check:i18n && pnpm check:tokens && pnpm check:contrast && pnpm check:inline
pnpm check:wasm
node scripts/check-time.mjs && node scripts/check-calibration.mjs
pnpm check:devserver # after starting the dev server
pnpm e2e:all          # browser suites: dev server on :5183 + Playwright's Chromium
pnpm build && pnpm check:csp   # production build under the desktop app's Content Security Policy

cd ../..                               # the documentation site (docs-site/)
cargo build -p xv-cli && node docs-site/scripts/gen.mjs --check   # generated pages match the sources
pnpm --filter @xvdata/docs-site build                            # English and Chinese; dead links fail
```

The documentation site includes generated pages. The command-line reference comes from the
CLI's command table (`xvdata __commands`), the extension API from the interface comments in
`apps/web/src/extensions/protocol.ts`, and both need their English text in `docs-site/scripts/data/*.json`.
After changing those sources, run `pnpm --filter @xvdata/docs-site gen` and commit the result. Pages
exist in English and Chinese. The check also fails when a page is missing in one language or the
two have different headings.

The public e2e suites use the restored synthetic samples under `apps/web/public/samples/` and
`apps/web/public/ros-samples/`. Two more fixtures are generated locally. Use
`tests/synth/make-long.sh` for the one-hour sample `drive-long-1h`. It requires Python with
`rosbags`, `mcap` and `numpy`, plus `ffmpeg` and `xv-cli`. The `bundle-sparse.mjs` suite builds
the single-file variant of `drive` from the directory package when it starts. Run `pnpm e2e:list`
to see which fixtures each suite needs. `pnpm e2e:all` reports any suites skipped for missing samples.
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
changes to playback or fetching should also run `pnpm perf:gate`. Check package access over
HTTP and from local files, with both directory and single-file packages. Test missing resources
against a server that returns HTTP 404. For extension templates, run `node registry/build.mjs --check`.

Start from `develop` and target `develop` in your pull request. Describe the user-visible change,
link the issue it closes, and say how it was verified (which suites, on which data). Keep commits
focused. Include reproduction steps and mention skipped tests, failures and coverage gaps.

Maintainers merge `develop` into `main` only for a release, after all checks pass on the
candidate commit. Wait for all checks on `main` to pass before tagging that exact commit.
Review the [desktop checklist](docs/desktop-release-checklist.md) for Windows (x64 and ARM64), macOS (Intel x64) and Linux (x64 and ARM64).
Verify the source history with `python3 scripts/inspect-source.py` before publishing. Release
the desktop installers, portable packages, updates and signatures separately from the public
sample catalog and the website.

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
