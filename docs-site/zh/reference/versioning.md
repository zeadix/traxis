---
title: 版本与兼容性
outline: [2, 3]
---

::: info
这一页暂时只有英文版。
:::

This page defines what a traxis version number promises, which format versions a reader must
support, and how the format specification changes. It applies from the first public pre-release
(0.2.0) onward.

## Semantic versioning

traxis follows [SemVer 2.0.0](https://semver.org/spec/v2.0.0.html), with the usual reading of the
0.x range:

| Segment | Before 1.0 | From 1.0 |
| --- | --- | --- |
| major | `0` | incompatible changes to the CLI interface, the public APIs or the **frozen** format |
| minor | new features; **may** break the CLI interface and the public APIs | backward-compatible features |
| patch | fixes | fixes |

The version lives in three places and they always change together:
[`Cargo.toml`](https://github.com/zeadix/traxis/blob/main/Cargo.toml) (`workspace.package.version`), [`apps/web/package.json`](https://github.com/zeadix/traxis/blob/main/apps/web/package.json)
and [`apps/desktop/src-tauri/tauri.conf.json`](https://github.com/zeadix/traxis/blob/main/apps/desktop/src-tauri/tauri.conf.json).
Each crate's `CRATE_VERSION` and the `generator_version` a converter writes into a package's
`manifest.json` are taken from that one number.
`xvdata --version` prints it.

Releases are tagged `vX.Y.Z` and described in [CHANGELOG.md](https://github.com/zeadix/traxis/blob/main/CHANGELOG.md). There is no fixed
cadence; a release is cut when the changes on `main` are worth shipping and the nightly jobs have
been green.

## Format compatibility promise

The XVP format has a **format generation** (today: 2 — `XVIDX002`, `XVBLK002`, `XVPAK002`) and,
within a generation, additive **revisions** recorded in the manifest (v2.1 added `channels`,
v2.2 added the precomputed fields).

A reader is compatible with a generation when it passes the conformance vectors for that
generation (see below). We promise:

1. **Readers support the current generation and the one before it.** As of 0.2.0 only generation 2
   has been released, so there is nothing older to support yet. From the release that introduces
   generation N + 1, generation N stays readable until the release that introduces generation
   N + 2, and the release notes must say when support for a generation ends.
2. **Writers always write the current generation**, and only revisions that older readers of the
   same generation can ignore. A field that an older reader cannot skip is a new generation.
3. **Revisions are additive only.** A revision may add optional manifest fields, block types or
   sidecar kinds. It may not change the meaning of an existing field, an encoding, a magic
   string or a header layout.
4. **Determinism is part of the format.** The same input and the same options produce
   byte-identical packages (spec §8); a change that alters the bytes of an existing package
   without changing the input is a format change and follows this policy.
5. **A generation is frozen at 1.0.0.** Generation 2 does not change incompatibly afterwards;
   anything incompatible becomes generation 3 with the full support window of rule 1.

Security fixes to a decoder are not format changes and ship in every supported generation.

## What needs an RFC

A change needs an [RFC](https://github.com/zeadix/traxis/blob/main/rfcs/README.md) before it is implemented when it does any of these:

- adds a format generation or changes a magic string, a header or an encoding;
- adds a revision (a new optional field, block type or sidecar kind);
- changes a rule in [format-spec.md](https://github.com/zeadix/traxis/blob/main/format-spec.md) sections 2–8 (byte order, time base,
  determinism, validation rules) or the XVP/1 streaming protocol;
- changes a public interface: the CLI's commands and exit codes, the sandbox extension
  API, the postMessage API, the documented URL parameters, or the live protocols.

It does not need one for bug fixes, performance work that keeps bytes and interfaces unchanged,
new panels, new CLI flags that do not change existing behaviour, or documentation.

A change that needs an RFC also updates the conformance vectors in the same pull request as the
code. A generation's vectors are append-only: a vector is never edited or removed after a
release covers it. A bug in a vector is fixed by adding a new one and noting it in the
[conformance README](https://github.com/zeadix/traxis/blob/main/format/conformance/README.md).

## Conformance vectors

[`format/conformance/`](https://github.com/zeadix/traxis/tree/main/format/conformance) holds small, documented packages. Third-party
implementations use them to check that they read generation 2 correctly; traxis itself runs them
in its tests and in CI:

```sh
xvdata validate --conformance format/conformance
```

Each vector names one of four checks — `index.decode`, `block.decode`, `package.validate`,
`bundle.verify` — and what must happen. A valid vector must decode to the summary recorded in
`expect.json`. A corrupt vector must be rejected for a reason of the class recorded in
`expect.json` (`invalid-magic`, `header-crc`, `unexpected-eof`, …); the error type and message are
the implementation's own. The README in that directory lists every vector and every class.

Byte-exact writer vectors (the files a writer must produce for a fixed input) live in
[`format/golden/`](https://github.com/zeadix/traxis/tree/main/format/golden) and are checked by `cargo test --workspace`. They are
generated, and so are the conformance vectors: if a change makes the generator produce different
bytes, the reader or writer changed behaviour and the change gets a look before it is committed.

## Public APIs

| API | Stability | Notes |
| --- | --- | --- |
| CLI (`xvdata <command>`) | stable within a minor series | exit codes are fixed: 0 success, 2 usage error, 1 data error; `xvdata <command> --help` documents every flag; a command flagged *experimental* may change in any release |
| File format | see above | |
| Extension API (`.xvext` packages) | API 3 only | Packages must explicitly target engine 3.0.0. Installation and startup reject older targets. The package and viewer versions are independent of the engine. |
| postMessage API (embedding) | v2 only | Each request and reply uses `xvdata.v2`. Unversioned messages are ignored. |
| URL parameters | documented set is stable | undocumented parameters are debug aids and carry no guarantee |
| Rust crates | no stability promise before 1.0 | the core crates are re-exported for in-tree use; publishing to crates.io comes with their own semver |

## Deprecation policy

A deprecated interface is announced in the release notes, marked in the documentation and in the
interface itself (a console warning, a CLI warning, an HTTP header), and removed no earlier than
the next minor release. For 0.x versions "next minor" means the next minor release plus at least
one month.
