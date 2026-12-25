---
layout: home

hero:
  name: traxis
  text: Convert, replay, visualise
  tagline: Robotics recordings that open over plain HTTP, seek by keyframe and play in a browser or on the desktop. MCAP, ROS 1 bags and ROS 2 db3 in — one package format out.
  image:
    src: /icon.svg
    alt: traxis
  actions:
    - theme: brand
      text: Tutorials
      link: /guide/learn
    - theme: alt
      text: Quick start
      link: /guide/quick-start
    - theme: alt
      text: Concepts
      link: /guide/concepts
    - theme: alt
      text: GitHub
      link: https://github.com/zeadix/traxis

features:
  - title: Plays over HTTP
    details: A package is a folder of static files, or one zip-style .xvp file. The viewer fetches blocks and groups of pictures by byte range, as it plays. Nothing has to run on the server.
  - title: Opens ready to work
    details: Numeric paths, field summaries, recommended panels and scene bounds are computed during conversion, so a package opens with a workspace already laid out and plots need no scan.
  - title: Built for weak links
    details: Adaptive prefetch, a playback head that stays on the picture when bandwidth is short, keyframe-only scrubbing at high speeds and precompressed indexes.
  - title: 3D, video and plots
    details: A 3D scene with TF, point clouds and URDF models, HEVC and H.264 video tracks decoded with WebCodecs, and multi-curve plots with filter expressions.
  - title: Layouts travel with the package
    details: Annotations, layouts and robot models are sidecar files. Share a layout as a link, or ship it inside the package.
  - title: Open format, Rust core
    details: A documented binary format with conformance vectors, a CLI, and a web viewer that runs the same Rust code as WebAssembly. Released under the MIT License.
---
