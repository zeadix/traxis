# Maintainers

traxis is maintained by the people listed below. They review pull requests, triage issues, cut
releases and are the contact for conduct and security reports. To become a maintainer, contribute
consistently and be proposed by an existing maintainer; see [CONTRIBUTING.md](CONTRIBUTING.md).

<!-- 在公开仓库前把 handle 换成 GitHub 账号；此处不写个人邮箱以外的隐私信息 -->

| Area | Maintainer | Responsibility |
| --- | --- | --- |
| overall, format, converter, CLI | @zeadix | architecture, releases, `docs/rfcs/` |
| web viewer | @zeadix | `apps/web`, wasm artefacts, e2e suite |
| desktop app | @zeadix | `apps/desktop`, release pipeline |

## Release checklist (short form)

1. `main` is green on the three-platform CI and the nightly jobs.
2. Update `CHANGELOG.md` and the version in `Cargo.toml`, `apps/web/package.json` and
   `apps/desktop/src-tauri/tauri.conf.json` together.
3. Tag `vX.Y.Z`; the release workflow builds the CLI, the desktop installers, the web `dist` and
   the checksum manifest.
4. Smoke-test the published artefacts on a clean machine (see
   `docs/desktop-release-checklist.md`) before announcing.
