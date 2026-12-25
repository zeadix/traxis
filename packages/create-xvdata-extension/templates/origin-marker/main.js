xvdata.registerLayer("origin", {
  build() {
    return [{
      id: "example-origin-marker",
      frame_id: "",
      spheres: [{ size: { x: 0.5, y: 0.5, z: 0.5 }, color: { r: 1, g: 0.55, b: 0.1, a: 0.8 } }],
    }];
  },
});
