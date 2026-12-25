/**
 * 3D 图层 + 消息转换器：都跑在扩展的后台沙箱里（不显示的那个）。
 *   - 图层：每次场景重建前，宿主调 build({ timeNs })，返回 SceneUpdate 的实体（frame_id 走 TF）；
 *   - 转换器：宿主读到匹配 topicPattern 的消息时调 transform(base64, meta)，返回替换后的文本。
 */
// 一个跟着 base_link 走的半透明盒子，随播放头绕 z 轴慢慢转
xvdata.registerLayer("marker-box", {
  build({ timeNs }) {
    const phase = ((timeNs / 1e9) % 6) / 6;
    const a = phase * Math.PI * 2;
    return [
      {
        id: "ext-marker-box",
        frame_id: "base_link",
        lifetime: { sec: 0, nsec: 500_000_000 },
        cubes: [
          {
            pose: { position: { x: 2.2 + Math.cos(a) * 0.4, y: Math.sin(a) * 0.4, z: 0.6 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            size: { x: 0.5, y: 0.5, z: 0.5 },
            color: { r: 0.2, g: 0.95, b: 0.75, a: 0.6 },
          },
        ],
      },
    ];
  },
});

// 演示用的转换器：把 JSON 文本整个改成大写（真实用途是把私有 schema 映射到 foxglove.*）
const decode = (b64) => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};
const encode = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
xvdata.registerTransform("upper", {
  transform: (base64) => encode(decode(base64).toUpperCase()),
});
