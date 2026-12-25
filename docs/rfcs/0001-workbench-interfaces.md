- Start Date: 2026-12-24
- RFC: 0000
- Status: Proposed
- Related: [Interface versions](../versioning.md)

# Summary

Use the API 3 sandbox for all workbench extensions. Accept only `xvdata.v2` messages on the separate embedding bridge.

# Motivation

A script URL previously ran directly in the viewer. A script could access the host DOM and bypass the permission checks applied to installed packages. Two playback protocols also duplicated state responses.

# Guide-level explanation

Install `.xvext` packages through Tools → Extensions. Replace script examples with Channel inspector and Origin marker from the registry. Re-add old script panels using their packaged counterparts. Embedding pages send `xvdata.v2` with a request ID.

# Reference-level explanation

Package installation and restoration validate `engines` before loading code. The sandbox exposes `xvdata` and uses RPC marker 3. The main window no longer registers a script API. Only the parent, opener and desktop self-bridge can issue playback commands. Sandbox children use permission-checked RPC. See [extensions](../../docs-site/reference/extensions.md) and [embedding](../../docs-site/guide/embed.md).

## Drawbacks

Standalone scripts require a manifest and new handlers. Integrators using unversioned messages must update their callers.

## Rationale and alternatives

A compatibility shim for arbitrary page scripts would preserve privileged execution. Migrating the examples before launch keeps one permission model.

# Prior art

The existing packaged panel and layer runners already isolate each extension in a sandboxed iframe.

# Unresolved questions

None for the pre-release transition.

# Compatibility

The pre-release change drops script API 1, package API 2 and the unversioned embedding protocol. It leaves XVP bytes, format generations and conformance vectors unchanged.
