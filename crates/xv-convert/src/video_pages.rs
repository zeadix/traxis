//! Optional cross-track transfer hints. Only whole, aligned GOP payload pages
//! qualify. Header, timestamp and camera identity bytes are never substituted.
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

const PAGE: usize = 65536;
const SEARCH_LIMIT: usize = 32768;
const REF_LIMIT: usize = 4096;
pub(crate) type PageTable = BTreeMap<String, Vec<(String, u64)>>;

#[derive(Default)]
pub(crate) struct VideoPages {
    first: BTreeMap<[u8; 32], (u32, u64)>,
    paths: Vec<String>,
    refs: usize,
    groups: PageTable,
}

impl VideoPages {
    pub(crate) fn observe(&mut self, path: &str, offset: u64, payload: &[u8]) {
        let skip = (PAGE - offset as usize % PAGE) % PAGE;
        if self.refs >= REF_LIMIT || payload.len() < skip + PAGE {
            return;
        }
        if self.paths.last().map(String::as_str) != Some(path) {
            if self.paths.len() >= SEARCH_LIMIT {
                return;
            }
            self.paths.push(path.to_owned());
        }
        let id = (self.paths.len() - 1) as u32;
        for (i, bytes) in payload[skip..].as_chunks::<PAGE>().0.iter().enumerate() {
            let page = offset.div_ceil(PAGE as u64) + i as u64;
            let hash: [u8; 32] = Sha256::digest(bytes).into();
            if let Some(&(original, n)) = self.first.get(&hash) {
                if original == id {
                    continue;
                }
                let hex = format!("{:x}", sha2::digest::Output::<Sha256>::from(hash));
                let group = self.groups.entry(hex).or_default();
                if group.is_empty() {
                    group.push((self.paths[original as usize].clone(), n));
                    self.refs += 1;
                }
                group.push((path.to_owned(), page));
                self.refs += 1;
                if self.refs + 2 > REF_LIMIT {
                    self.refs = REF_LIMIT;
                    break;
                }
            } else if self.first.len() < SEARCH_LIMIT {
                self.first.insert(hash, (id, page));
            }
        }
    }
    pub(crate) fn finish(self) -> PageTable {
        self.groups
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_duplicate_interiors_are_shared() {
        let mut pages = VideoPages::default();
        let mut a = vec![7; PAGE * 3 - 20];
        pages.observe("a", 13, &a);
        assert!(pages.groups.is_empty());
        a[0] = 42;
        pages.observe("b", 13 + PAGE as u64, &a);
        a[PAGE] = 0;
        pages.observe("c", 13, &a);
        pages.observe("d", 0, &[7; 3]);
        let table = pages.finish();
        assert_eq!(table.len(), 1);
        assert_eq!(
            table.values().next().unwrap(),
            &[("a".into(), 1), ("b".into(), 2)]
        );
    }
}
