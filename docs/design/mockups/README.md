# 界面美化方案样张（U 组立项）

三个视觉方向做成**可实时切换的皮肤**（配色 / 字号 / 圆角 / 间距 / 标题栏样式 / 3D 环境）× 明暗主题，共 6 种组合。

**先打开 [index.html](index.html)**：顶栏 `A · Studio | B · Air | C · Cockpit` 实时切换皮肤，
旁边按钮切换明暗。3D 场景、Plot、时间轴都由画布真实绘制并随皮肤重绘；相机画面取自仓库里的合成样例（`apps/web/public/samples/drive`），俯视图是画出来的示意图，没有真实数据。
支持 `?skin=studio|air|cockpit&theme=dark|light` 直达某个组合。

三个皮肤共用同一套外壳结构（单行应用栏 + 左侧面板库 + 右侧上下文面板 + 多轨道时间轴 + 状态栏），
差异全部是令牌级的——所以能切换，而不是三套代码。下表的单皮肤文件用于出对比截图。

| 方向 | 气质 | 打开 | 截图 |
| --- | --- | --- | --- |
| A · Studio | 暗色工作室：安静克制，蓝色点缀，信息密度高，最接近现状 | [studio.html](studio.html) | [深](shots/studio-dark.jpg) · [浅](shots/studio-light.jpg) |
| B · Air | 轻盈专业：浅色优先，留白呼吸感，卡片 + 柔和阴影，彩色面板图标 | [air.html](air.html) | [深](shots/air-dark.jpg) · [浅](shots/air-light.jpg) |
| C · Cockpit | 驾驭舱：高对比技术感，琥珀 + 青，等宽读数，发光地平线 | [cockpit.html](cockpit.html) | [深](shots/cockpit-dark.jpg) · [浅](shots/cockpit-light.jpg) |

对比图：[整屏 · 深色](shots/compare-dark.jpg) · [整屏 · 浅色](shots/compare-light.jpg) ·
[3D 面板 · 深色](shots/compare-3d-dark.jpg) · [3D 面板 · 浅色](shots/compare-3d-light.jpg)

三个方案共用同一套外壳结构（单行应用栏 + 左侧面板库 + 右侧上下文面板 + 多轨道时间轴 + 状态栏），
只在设计语言上分化——比较的是风格，不是内容。

## 重新生成

```sh
node docs/design/mockups/build.mjs          # 生成三个 html（结构 + 令牌 + 画布绘制都在这里）
cd apps/web && npm run shots:mockups        # 截图（明/暗各一张 + 对比图）到 shots/
```
