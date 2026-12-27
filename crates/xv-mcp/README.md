# Traxis MCP over stdio

Start `xvdata mcp` for local recordings. Start the desktop app with `--mcp` for playback control. Send one JSON-RPC 2.0 message per line.

## Probe before calling tools

Start with an initialization request.

```json
{"jsonrpc":"2.0","id":"hello","method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"review","version":"1.0"}}}
```

Check `result.protocolVersion` before continuing. Traxis supports `2025-06-18` and proposes it when a client requests another version. If your client cannot use that version, close the session. This follows the [MCP version negotiation rules](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle#version-negotiation). The software version appears separately in `result.serverInfo.version`.

Read `result.capabilities.tools` and the optional `result.capabilities.experimental["com.zeadix.traxis"].playback` flag. After agreeing on a protocol, send the notification and inspect the tool list.

```jsonl
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":"list","method":"tools/list"}
```

The CLI offers `open`, `list_channels`, `series`, `query`, `make_layout` and `export_clip`. Check the returned names and input schemas. Only call `playback_state` if the list includes it.

```json
{"jsonrpc":"2.0","id":"state","method":"tools/call","params":{"name":"playback_state","arguments":{}}}
```

Requests need an ID. Notifications never invoke tools. Check both the JSON-RPC `error` and the tool result's `isError` before decoding the first text item. A desktop playback bridge may be present while the viewer is still opening.
