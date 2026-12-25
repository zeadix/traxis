# hello-panel

A minimal traxis extension (API v3). It adds one panel, **Hello · playhead clock**, to the
"Panels" menu: the playhead time, the latest value of a numeric channel, play / pause and a
back-to-start button.

```sh
xvdata ext pack . -o hello-panel.xvext     # build the package
xvdata ext validate hello-panel.xvext       # check the manifest
```

In the viewer, open **Views → Extensions → install from file** and pick the `.xvext`, or load it
without installing with `?ext=http://localhost:5183/hello-panel.xvext` in the address bar.

Permissions asked for: `data:read` (channels, messages, subscriptions), `playback:control`
(play / pause / seek), `storage` (not used yet — here to show the declaration).
