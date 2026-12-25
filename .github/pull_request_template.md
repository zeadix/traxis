<!-- Thanks! Title as `type(scope): summary` (e.g. `feat(cli): add --profile`), Chinese or English; sign off each commit (`git commit -s`). -->

## What changed

<!-- The change as a user sees it. Reference issues with `Closes #123`. -->

## Why this way

<!-- Trade-offs, deviations from the plan documents, anything reviewers should look at closely. Delete the section if there is nothing to say. -->

## How it was verified

<!-- Which tests / e2e suites, on which data, the key numbers. Say plainly what was not run. -->

- [ ] `cargo test --workspace` (Rust changed)
- [ ] `pnpm e2e:all` (viewer or fetch path changed)
- [ ] touched `crates/`: ran `pnpm build:wasm` and committed the artefacts
