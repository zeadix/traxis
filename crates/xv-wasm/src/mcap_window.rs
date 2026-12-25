//! Indexed MCAP windows are uncompressed, resident XVP packs with a secondary
//! index. Carry one predecessor per channel, without retaining prior packages.
use super::XvpPackage;
use std::collections::HashMap;
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use xv_format::types::{Compression, MESSAGE_PREFIX_LENGTH};

pub(super) type Prior = HashMap<u16, (u64, Rc<[u8]>)>;
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[wasm_bindgen]
impl XvpPackage {
    /// Called only on an automatic forward transition within the same file.
    /// A fresh open, seek or loop does not inherit the previous playhead.
    pub fn continue_mcap(&mut self, previous: &XvpPackage, boundary_ns: f64) {
        let candidates: Vec<_> = self
            .index
            .channels
            .iter()
            .filter_map(|ch| {
                let id = ch.channel_id;
                let (stamp, bytes) = previous.mcap_sample(id, boundary_ns)?;
                Some((id, stamp, bytes))
            })
            .collect();
        // Keep small state topics even when a single large frame exceeds the budget.
        let mut prior = Prior::new();
        let mut remaining = MAX_BYTES;
        for small in [true, false] {
            for &(id, stamp, bytes) in &candidates {
                if (bytes.len() <= 64 * 1024) != small || bytes.len() > remaining {
                    continue;
                }
                remaining -= bytes.len();
                let data = previous
                    .mcap_prior
                    .as_ref()
                    .and_then(|p| p.get(&id))
                    .filter(|(_, old)| std::ptr::eq(old.as_ref(), bytes))
                    .map_or_else(|| Rc::from(bytes), |(_, old)| old.clone());
                prior.insert(id, (stamp, data));
            }
        }
        self.mcap_prior = Some(prior);
    }
}

impl XvpPackage {
    /// Timestamp probes and payload reads must select the exact same record.
    /// A shared track may have no samples of this channel in its newest block.
    pub(super) fn mcap_sample(&self, id: u16, time_ns: f64) -> Option<(u64, &[u8])> {
        let channel = self.index.channels.iter().find(|c| c.channel_id == id)?;
        let track = self
            .index
            .tracks
            .iter()
            .find(|t| t.track_id == channel.track_id);
        if let Some(track) = track {
            for block in self.index.track_blocks(track).iter().rev() {
                if block.start_time_ns as f64 > time_ns {
                    continue;
                }
                let path = self.index.file_paths.get(block.pack_path_id as usize)?;
                if !self.ensure_block_cache(path, block).ok()? {
                    return None;
                }
                let cache = self.block_cache.borrow();
                let parsed = cache.get(&Self::block_key(path, block))?;
                let Some(entries) = parsed.by_channel.get(&id) else {
                    continue;
                };
                let pos = entries.partition_point(|e| e.log_time_ns as f64 <= time_ns);
                if pos == 0 {
                    continue;
                }
                let entry = &entries[pos - 1];
                let cell = parsed.cells.get(entry.cell_id as usize)?;
                if parsed.compression != Compression::None || cell.channel_id != id {
                    return None;
                }
                let start = (block.pack_offset as usize)
                    .checked_add(parsed.payload_start)?
                    .checked_add(cell.payload_offset as usize)?;
                let cell = self
                    .packs
                    .get(path)?
                    .data
                    .get(start..start.checked_add(cell.stored_size as usize)?)?;
                let offset = entry.offset_in_cell;
                let end = offset
                    .checked_add(MESSAGE_PREFIX_LENGTH)?
                    .checked_add(entry.message_length)?;
                return Some((entry.log_time_ns, cell.get(offset..end)?));
            }
        }
        let (stamp, record) = self.mcap_prior.as_ref()?.get(&id)?;
        (*stamp as f64 <= time_ns).then_some((*stamp, record.as_ref()))
    }
}
