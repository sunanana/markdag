// 計算の中で作った番号や座標を鍵にする、引くのが速い表。
// 鍵は外から渡された文字ではないので、わざと同じ値に寄せられることは考えない。
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

pub(in crate::layout) type QuickMap<K, V> = HashMap<K, V, BuildHasherDefault<Mixer>>;
pub(in crate::layout) type QuickSet<K> = HashSet<K, BuildHasherDefault<Mixer>>;

#[derive(Default)]
pub(in crate::layout) struct Mixer(u64);

impl Hasher for Mixer {
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 32)
    }

    fn write(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.write_u64(u64::from(byte));
        }
    }

    fn write_u64(&mut self, value: u64) {
        self.0 = (self.0.rotate_left(23) ^ value).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }

    fn write_i64(&mut self, value: i64) {
        self.write_u64(value as u64);
    }

    fn write_usize(&mut self, value: usize) {
        self.write_u64(value as u64);
    }

    fn write_u32(&mut self, value: u32) {
        self.write_u64(u64::from(value));
    }

    fn write_u8(&mut self, value: u8) {
        self.write_u64(u64::from(value));
    }
}
