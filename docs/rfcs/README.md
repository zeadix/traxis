# RFCs

An RFC (request for comments) is the design record for a change to the XVP format or to a public
interface. [versioning.md](../versioning.md) says which changes need one; everything else goes
straight to a pull request.

## Process

1. **Propose.** Copy [`0000-template.md`](0000-template.md) to `NNNN-short-title.md` (next free
   number), fill it in, and open a pull request with the label `rfc`. The RFC is *Proposed* while
   that pull request is open.
2. **Discuss.** Discussion happens in the pull request. The author updates the document in place;
   alternatives that were rejected stay listed, with the reason, so the decision can be
   understood later.
3. **Accept or reject.** A maintainer marks the RFC *Accepted* or *Rejected* by changing the
   status line; the pull request is then merged, either way. Accepted RFCs wait in
   `accepted/` until they are implemented.
4. **Implement.** The implementing pull request links the RFC and moves the file to
   `implemented/` with the release that ships it. If the implementation changes the design, the
   RFC is updated first.

An RFC may be superseded by a later one; the old file stays, with a link to its successor.

## What goes in an RFC

The format, its rules and compatibility promises live in
[format-spec.md](../format-spec.md); public interfaces are documented where they are implemented.
An RFC is the reasoning behind a change: the problem, the options, the decision and its cost. Keep
it short. Code belongs in the pull request, not in the RFC.

## Index

| RFC | Title | Status |
| --- | --- | --- |
| [0001](0001-workbench-interfaces.md) | Sandbox extensions and versioned embedding | Proposed |
| [0002](0002-recording-provenance.md) | Recording identity and MCAP companion records | Proposed |
| [0003](0003-shared-video-pages.md) | Identical encoded video pages | Proposed |
