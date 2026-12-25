// Request Chromium's bundled software adapter on hosts without a system Vulkan ICD.
// Keep ANGLE and Dawn on the same implementation even when Mesa is absent.
export const swiftshader = [
  "--enable-unsafe-webgpu", "--enable-unsafe-swiftshader",
  "--use-angle=swiftshader", "--use-vulkan=swiftshader",
  "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan",
];
