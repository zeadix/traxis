//! CRC32（IEEE 802.3 / zlib 兼容，多项式 0xEDB88320）。
//! 块头、负载与索引使用同一算法，原生平台的大负载可用硬件加速。

const fn make_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

static TABLE: [u32; 256] = make_table();

/// Continue an IEEE CRC across uncompressed cells in payload order.
#[cfg(not(target_arch = "wasm32"))]
pub fn extend_payload(crc: u32, data: &[u8]) -> u32 {
    let mut hasher = crc32fast::Hasher::new_with_initial(crc);
    hasher.update(data);
    hasher.finalize()
}

/// Append a previously checksummed byte range without reading it again.
#[cfg(not(target_arch = "wasm32"))]
pub fn append_crc(crc: u32, next: u32, len: usize) -> u32 {
    let mut hasher = crc32fast::Hasher::new_with_initial(crc);
    hasher.combine(&crc32fast::Hasher::new_with_initial_len(next, len as u64));
    hasher.finalize()
}

#[cfg(target_arch = "wasm32")]
pub fn extend_payload(crc: u32, data: &[u8]) -> u32 {
    extend_portable(crc, data)
}

/// Slicing-by-8 for browser imports. The small XVP reader still uses the
/// bytewise variant and doesn't link these tables.
#[cfg(any(target_arch = "wasm32", test))]
fn extend_portable(crc: u32, data: &[u8]) -> u32 {
    static TABLES: [[u32; 256]; 8] = {
        let mut rows = [make_table(); 8];
        let mut n = 1;
        while n < 8 {
            let mut i = 0;
            while i < 256 {
                let prev = rows[n - 1][i];
                rows[n][i] = (prev >> 8) ^ rows[0][prev as u8 as usize];
                i += 1;
            }
            n += 1;
        }
        rows
    };
    let mut c = !crc;
    let (chunks, tail) = data.as_chunks::<8>();
    for word in chunks {
        let [a, b, d, e] = (c ^ u32::from_le_bytes(word[..4].try_into().unwrap())).to_le_bytes();
        c = TABLES[7][a as usize]
            ^ TABLES[6][b as usize]
            ^ TABLES[5][d as usize]
            ^ TABLES[4][e as usize]
            ^ TABLES[3][word[4] as usize]
            ^ TABLES[2][word[5] as usize]
            ^ TABLES[1][word[6] as usize]
            ^ TABLES[0][word[7] as usize];
    }
    crc32_extend(!c, tail)
}

/// 计算 CRC32（等价 zlib crc32(data) / Python zlib.crc32）。
pub fn crc32(data: &[u8]) -> u32 {
    crc32_extend(0, data)
}

/// 在已有 CRC 基础上继续计算（等价 zlib crc32(crc, data)）。
pub fn crc32_extend(crc: u32, data: &[u8]) -> u32 {
    let mut c = !crc;
    for &b in data {
        c = TABLE[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
    }
    !c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_vectors() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(
            crc32(b"The quick brown fox jumps over the lazy dog"),
            0x414F_A339
        );
    }

    #[test]
    fn payload_matches_bytewise_for_every_cell_boundary() {
        let data: Vec<_> = (0..513).map(|n| (n * 31) as u8).collect();
        let expected = crc32(&data);
        for split in 0..=data.len() {
            assert_eq!(
                extend_payload(extend_payload(0, &data[..split]), &data[split..]),
                expected
            );
            assert_eq!(
                extend_portable(extend_portable(0, &data[..split]), &data[split..]),
                expected
            );
        }
    }

    #[test]
    fn extend_matches_whole() {
        let data = b"hello xvdata format spec block payload";
        assert_eq!(crc32_extend(crc32(&data[..10]), &data[10..]), crc32(data));
    }
}
