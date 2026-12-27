// Standalone benchmark adapter, not linked into the reader. Build with
// c++ -std=c++17 -O3 scripts/bench-draco.cpp -ldraco -o /tmp/bench-draco
#include <draco/compression/decode.h>
#include <draco/compression/encode.h>
#include <draco/point_cloud/point_cloud_builder.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <cstdlib>
#include <vector>

using Clock = std::chrono::steady_clock;
using Sample = std::array<double, 5>;

int main(int argc, char **argv) {
  constexpr unsigned stride = 20;  // xyz float32, intensity and original index uint32
  const auto length = argc == 2 ? std::strtoul(argv[1], nullptr, 10) : 0;
  if (!length || length % stride != 0 || length > 10000000) return 1;
  std::vector<char> raw(length);
  if (!std::cin.read(raw.data(), length)) return 1;
  const auto count = static_cast<uint32_t>(raw.size() / stride);
  std::vector<char> out(raw.size());
  Sample enc_ms{}, dec_ms{};
  uint32_t bytes = 0;
  for (int run = -1; run < 5; ++run) {
    auto start = Clock::now();
    draco::PointCloudBuilder builder;
    builder.Start(count);
    const int pos = builder.AddAttribute(draco::GeometryAttribute::POSITION, 3, draco::DT_FLOAT32);
    const int aux = builder.AddAttribute(draco::GeometryAttribute::GENERIC, 2, draco::DT_UINT32);
    builder.SetAttributeValuesForAllPoints(pos, raw.data(), stride);
    builder.SetAttributeValuesForAllPoints(aux, raw.data() + 12, stride);
    auto pc = builder.Finalize(false);
    draco::Encoder encoder;
    encoder.SetEncodingMethod(draco::POINT_CLOUD_SEQUENTIAL_ENCODING);
    encoder.SetSpeedOptions(5, 5);
    encoder.SetAttributeQuantization(draco::GeometryAttribute::POSITION, 16);
    draco::EncoderBuffer buffer;
    if (!pc || !encoder.EncodePointCloudToBuffer(*pc, &buffer).ok()) return 2;
    auto encoded = Clock::now();
    bytes = buffer.size();
    draco::DecoderBuffer input;
    input.Init(buffer.data(), bytes);
    draco::Decoder decoder;
    auto decoded = decoder.DecodePointCloudFromBuffer(&input);
    if (!decoded.ok() || !decoded.value() || decoded.value()->num_points() != count) return 3;
    const auto *xyz = decoded.value()->GetNamedAttribute(draco::GeometryAttribute::POSITION);
    const auto *extra = decoded.value()->GetNamedAttribute(draco::GeometryAttribute::GENERIC);
    if (!xyz || !extra) return 4;
    for (uint32_t i = 0; i < count; ++i) {
      xyz->GetMappedValue(draco::PointIndex(i), out.data() + i * stride);
      extra->GetMappedValue(draco::PointIndex(i), out.data() + i * stride + 12);
    }
    auto done = Clock::now();
    if (run >= 0) {
      enc_ms[run] = std::chrono::duration<double, std::milli>(encoded - start).count();
      dec_ms[run] = std::chrono::duration<double, std::milli>(done - encoded).count();
    }
  }
  std::sort(enc_ms.begin(), enc_ms.end());
  std::sort(dec_ms.begin(), dec_ms.end());
  std::cout << bytes << " " << enc_ms[2] << " " << dec_ms[2] << "\n";
  std::cout.write(out.data(), out.size());
}
