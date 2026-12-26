// Optional Linux GPU probe. Do not infer WebCodecs hardware decode
// from the ANGLE renderer or from a WebGPU device.
export function gpuLaunchOptions(args = [], enabled = process.argv.includes("--gpu")) {
  if (!enabled) return {args};
  // Some Linux drivers accept headless WebGPU submissions yet composite a
  // black surface. Opt into a real display for both players in a comparison.
  if (process.env.XV_GPU_HEADED === "1") {
    const renderer = process.env.XV_GPU_ANGLE === "gl" ? ["--use-angle=gl"]
      : ["--enable-unsafe-webgpu", "--use-angle=vulkan", "--enable-features=Vulkan"];
    return {
      channel: "chromium", headless: false,
      args: [...args, "--ignore-gpu-blocklist", "--enable-gpu", "--use-gl=angle", ...renderer],
    };
  }
  return {
    channel: "chromium", headless: true,
    args: [...args, "--enable-gpu", "--enable-unsafe-webgpu", "--enable-features=Vulkan",
      "--use-angle=vulkan", "--disable-vulkan-surface"],
  };
}

export async function angleRenderer(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const {gpu} = await session.send("SystemInfo.getInfo");
    return gpu.auxAttributes?.glRenderer ?? "unknown";
  } finally {
    await session.detach();
  }
}

// Capture the adapters actually returned to the application. Querying for a
// separate adapter from a test may select a different integrated/discrete GPU.
export function recordAdapters() {
  window.graphicsAdapters = [];
  if (!navigator.gpu) return;
  const request = navigator.gpu.requestAdapter.bind(navigator.gpu);
  navigator.gpu.requestAdapter = async options => {
    const adapter = await request(options);
    const info = adapter?.info;
    if (info) window.graphicsAdapters.push({
      vendor: info.vendor, architecture: info.architecture, description: info.description,
      fallback: info.isFallbackAdapter,
    });
    return adapter;
  };
}
