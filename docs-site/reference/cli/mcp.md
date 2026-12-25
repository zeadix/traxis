# xvdata mcp

Serve a Model Context Protocol (stdio transport) tool surface over local packages: open / list_channels / series / query / export_clip / make_layout. One JSON-RPC message per line; Ctrl+D ends the session. Point an MCP client (Claude etc.) at the command xvdata with args ["mcp"].

```sh
xvdata mcp 
```
