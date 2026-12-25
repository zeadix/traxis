# @xvdata/viewer

把 [traxis](https://github.com/zeadix/traxis) 查看器嵌进任意页面：一个框架无关的
Web Component `<xvdata-viewer>`，外加 React 封装。实现是 iframe 加载查看器部署点，
经查看器的 postMessage API v2（文档站 guide/embed）驱动。

```html
<xvdata-viewer base="https://viewer.example" pkg="https://data.example/ride-42" theme="dark"></xvdata-viewer>
```

React：

```jsx
import { XvdataViewer } from "@xvdata/viewer/react";

<XvdataViewer base="https://viewer.example" pkg="https://data.example/ride-42" onState={(e) => …} />
```

## API

属性（都是查看器的 URL 参数）：`base`（部署点）、`pkg`、`t`、`layout`、`theme`、`skin`、
`lang`、`sparse`、`ext`。

方法：`seek(tNs)` / `play()` / `pause()` / `setSpeed(n)` / `getState()` / `getLayout()` /
`getVariables()`。

事件（CustomEvent，`detail` 是查看器的 v2 事件载荷）：`ready` / `state` / `error` /
`layoutChanged`。

发布：`npm publish`（要 OWNER 账号；`files` 只带 src/react/README）。
