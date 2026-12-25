---
layout: home

hero:
  name: traxis
  text: 转换、回放、可视化
  tagline: 机器人录制经普通的 HTTP 打开、按关键帧定位，在浏览器或桌面应用里回放。进来的是 MCAP、ROS 1 的 bag 和 ROS 2 的 db3，出去的是一种包格式。
  image:
    src: /icon.svg
    alt: traxis
  actions:
    - theme: brand
      text: 教程中心
      link: /zh/guide/learn
    - theme: alt
      text: 快速上手
      link: /zh/guide/quick-start
    - theme: alt
      text: 概念
      link: /zh/guide/concepts
    - theme: alt
      text: GitHub
      link: https://github.com/zeadix/traxis

features:
  - title: 经 HTTP 回放
    details: 一个包是一个放静态文件的目录，或者一个 zip 式的 .xvp 文件。查看器边播边按字节区间取块和图像组，服务器上什么都不用跑。
  - title: 打开即可用
    details: 数值路径、字段摘要、推荐面板和场景包围盒在转换时就算好了，包一打开就是排好的工作台，画曲线不用先扫一遍。
  - title: 为弱网设计
    details: 自适应预取，带宽不够时让播放头等画面，高倍速只拖关键帧，索引可以预压缩。
  - title: 3D、视频与曲线
    details: 带 TF、点云和 URDF 模型的 3D 场景，用 WebCodecs 解码的 HEVC 与 H.264 视频轨，带过滤表达式的多曲线图。
  - title: 布局随包走
    details: 标注、布局和机器人模型是随包文件。布局可以用链接分享，也可以放进包里。
  - title: 开放格式，Rust 内核
    details: 有文档的二进制格式和一致性向量，一个命令行工具，还有把同一份 Rust 代码跑成 WebAssembly 的网页查看器。项目采用 MIT 许可证。
---
