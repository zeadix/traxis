# xvdata mcp

以 Model Context Protocol（stdio 传输）把本地包的只读工具面提供给 AI 客户端：open / list_channels / series / query / export_clip / make_layout。每行一条 JSON-RPC 消息；Ctrl+D 结束。配置进 Claude 等 MCP 客户端时命令填 xvdata，参数填 ["mcp"]。

```sh
xvdata mcp 
```
