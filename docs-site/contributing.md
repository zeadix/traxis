# Contributing

traxis is developed in the open and contributions are welcome. The rules of the road are in the repository: [CONTRIBUTING.md](https://github.com/zeadix/traxis/blob/main/CONTRIBUTING.md) for the workflow and the checks, [SECURITY.md](https://github.com/zeadix/traxis/blob/main/SECURITY.md) for reporting security problems privately.

## Setting up a development environment

You need a stable Rust toolchain with the `wasm32-unknown-unknown` target, Node 22 and pnpm 10. The pnpm workspace lives at the repository root.

```sh
git clone <repository url> xvdata && cd xvdata
pnpm install
rustup target add wasm32-unknown-unknown
cargo build --release -p xv-cli

cd apps/web && pnpm dev      # the viewer at http://localhost:5183
```

`ffmpeg` is optional: without it, conversion works and keeps compressed images as they are.

## Where to start

- **A bug.** Open an issue with the output of `xvdata --version`, the command you ran, what happened and what you expected.
- **A change that touches the file format, a public interface (Extension API 3, the `postMessage` messages, address parameters) or the viewer's bundle size.** Open an issue first. The format is a compatibility contract: readers support the current version and the one before, and a change to `format/` needs an RFC and updated conformance vectors.
- **Anything else.** A pull request is fine. It should say what changed for users, which issue it closes, and how it was verified.

## What a change comes with

- Rust changes come with unit or integration tests. Anything on the fetch path comes with a browser test.
- Interface text goes through the dictionary (`apps/web/src/i18n.ts`); a gate rejects hard-coded strings.
- The WebAssembly artefacts are committed. After changing anything under `crates/`, run `cd apps/web && pnpm build:wasm` and commit the result.
- Documentation pages are generated from the source where that is possible: the command-line reference comes from the CLI's command table and the extension API from the interface comments. After changing those, run `pnpm --filter @xvdata/docs-site gen` and commit the result.

## Committing

Commits follow `type(scope): summary`, and each one carries a sign-off:

```sh
git commit -s -m "feat(cli): add …"
```

The sign-off is the [Developer Certificate of Origin](https://github.com/zeadix/traxis/blob/main/CONTRIBUTING.md#developer-certificate-of-origin): it certifies that you wrote the change, or have the right to submit it, under the project's MIT License.

## By participating

You agree to abide by the [Code of Conduct](https://github.com/zeadix/traxis/blob/main/CODE_OF_CONDUCT.md).
