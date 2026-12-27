// 書き間違いらしい語に、いちばん近い候補を 1 つ選ぶ (「もしかして」の案内)。同じ候補の並びに何度も聞けるよう、下ごしらえを持つ。
// 規則: 距離はコードポイント単位の編集距離で、隣り合う 2 字の入れ替えも 1 回と数える。語の長さで決まる上限より遠い候補は選ばない。
// 同じ距離なら先に渡された候補。語と同じ字の候補と、空の候補は選ばない
use std::ops::Range;

struct Candidate {
    // つないだ字の並びの中の、この候補の範囲
    chars: Range<usize>,
    letters: u64,
}

/// 下ごしらえをした候補の並び
#[derive(Default)]
pub(crate) struct Candidates {
    // 渡された順。空の候補は除いてある
    items: Vec<Candidate>,
    // 全部の候補の字をつないだもの
    chars: Vec<char>,
}

impl<S: AsRef<str>> FromIterator<S> for Candidates {
    fn from_iter<I: IntoIterator<Item = S>>(texts: I) -> Candidates {
        let mut candidates = Candidates::default();
        for text in texts {
            candidates.add(text.as_ref());
        }
        candidates
    }
}

impl Candidates {
    fn add(&mut self, text: &str) {
        let start = self.chars.len();
        self.chars.extend(text.chars());
        if start < self.chars.len() {
            self.items.push(Candidate {
                letters: letters_of(&self.chars[start..]),
                chars: start..self.chars.len(),
            });
        }
    }

    pub(crate) fn closest(&self, input: &str) -> Option<String> {
        let source: Vec<char> = input.chars().collect();
        let letters = letters_of(&source);
        // 選ぶ候補の距離の上限。1 つ選んだあとは、それより近い候補だけを選び直す
        let mut bound = (source.len() / 3).max(1);
        let mut rows = Rows::default();
        let mut best: Option<&[char]> = None;
        for candidate in &self.items {
            if source.len().abs_diff(candidate.chars.len()) > bound
                || (letters ^ candidate.letters).count_ones() as usize > bound * 2
            {
                continue;
            }
            let target = &self.chars[candidate.chars.clone()];
            if target == source {
                continue;
            }
            if let Some(distance) = distance_within(&source, target, bound, &mut rows) {
                best = Some(target);
                bound = distance - 1;
                if bound == 0 {
                    break;
                }
            }
        }
        best.map(|text| text.iter().collect())
    }
}

// 字の集まりを 64 ビットに畳んだ印。1 回の編集で変わるビットは多くて 2 つ (置き換えで 1 つ消えて 1 つ増える) なので、
// 違うビットの数の半分は距離を越えない
fn letters_of(chars: &[char]) -> u64 {
    chars.iter().fold(0, |letters, &c| {
        letters | 1 << (u32::from(c).wrapping_mul(0x9E37_79B1) >> 26)
    })
}

// 距離の表の、いまの行と手前の 2 行。候補ごとに確保し直さないために使い回す
#[derive(Default)]
struct Rows {
    before_previous: Vec<usize>,
    previous: Vec<usize>,
    current: Vec<usize>,
}

// 編集距離。bound を越えるなら None で、越えると分かった所で計算をやめる
fn distance_within(a: &[char], b: &[char], bound: usize, rows: &mut Rows) -> Option<usize> {
    // 同じ字で始まる所と終わる所は、そのまま対にするのがいちばん近い
    let same = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    let (a, b) = (&a[same..], &b[same..]);
    let same = a.iter().rev().zip(b.iter().rev());
    let same = same.take_while(|(a, b)| a == b).count();
    let (a, b) = (&a[..a.len() - same], &b[..b.len() - same]);
    if bound == 1 {
        // 残りの両端は違う字なので、1 回で直せるのは、どちらも 1 字までか、2 字の入れ替えだけ
        let is_swap = matches!((a, b), ([a, c], [d, b]) if a == b && c == d);
        return (a.len().max(b.len()) <= 1 || is_swap).then(|| a.len().max(b.len()).min(1));
    }
    let Rows {
        before_previous,
        previous,
        current,
    } = rows;
    previous.clear();
    previous.extend(0..=b.len());
    let mut previous_least = 0;
    for (i, &from) in a.iter().enumerate() {
        current.clear();
        current.push(i + 1);
        let mut least = i + 1;
        for (j, &to) in b.iter().enumerate() {
            let mut distance = (previous[j + 1] + 1)
                .min(current[j] + 1)
                .min(previous[j] + usize::from(from != to));
            if i > 0 && j > 0 && from == b[j - 1] && a[i - 1] == to {
                distance = distance.min(before_previous[j - 1] + 1);
            }
            current.push(distance);
            least = least.min(distance);
        }
        // 次の行は手前の行から、入れ替えでは 2 行手前から作る。どちらも全部が上限を越えていれば、このあとも越える
        if least > bound && previous_least > bound {
            return None;
        }
        previous_least = least;
        std::mem::swap(before_previous, previous);
        std::mem::swap(previous, current);
    }
    previous
        .last()
        .copied()
        .filter(|&distance| distance <= bound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::util::edit_distance;

    // 候補を全部、打ち切らずに比べる素朴な方法
    fn compared<'c>(input: &str, candidates: &[&'c str]) -> Option<&'c str> {
        let source: Vec<char> = input.chars().collect();
        let limit = if source.len() <= 2 {
            1
        } else {
            (source.len() / 3).max(1)
        };
        let mut best: Option<(&str, usize)> = None;
        for candidate in candidates {
            if *candidate == input || candidate.is_empty() {
                continue;
            }
            let distance = edit_distance(&source, &candidate.chars().collect::<Vec<char>>());
            if distance <= limit && best.is_none_or(|(_, least)| distance < least) {
                best = Some((candidate, distance));
            }
        }
        best.map(|(text, _)| text)
    }

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as usize) % limit
        }

        // letters の字を並べた、長さ 0 から longest までの語
        fn word(&mut self, letters: &[char], longest: usize) -> String {
            (0..self.below(longest + 1))
                .map(|_| letters[self.below(letters.len())])
                .collect()
        }

        // 語の字を消す、足す、置き換える、隣と入れ替える
        fn misspelled(&mut self, word: &str, letters: &[char]) -> String {
            let mut chars: Vec<char> = word.chars().collect();
            for _ in 0..self.below(4) {
                let at = self.below(chars.len() + 1);
                let letter = letters[self.below(letters.len())];
                match self.below(4) {
                    0 if at < chars.len() => {
                        chars.remove(at);
                    }
                    1 if at < chars.len() => chars[at] = letter,
                    2 if at + 1 < chars.len() => chars.swap(at, at + 1),
                    _ => chars.insert(at, letter),
                }
            }
            chars.into_iter().collect()
        }
    }

    #[test]
    fn nearest_agrees_with_comparing_every_candidate() {
        let few: Vec<char> = "abあ".chars().collect();
        let many: Vec<char> = "abcdeあいう作業実装😀1-".chars().collect();
        let mut random = Random(20_261_226);
        let mut found = 0;
        for round in 0..6_000 {
            let letters = if round % 2 == 0 { &few } else { &many };
            let mut words: Vec<String> = (0..1 + random.below(8))
                .map(|_| random.word(letters, 12))
                .collect();
            // 長い同じ字で始まるもの
            if random.below(4) == 0 {
                let start = random.word(letters, 20);
                words = words.iter().map(|word| format!("{start}{word}")).collect();
            }
            // 同じ候補が 2 回並ぶもの
            if random.below(3) == 0 {
                words.push(words[0].clone());
            }
            let texts: Vec<&str> = words.iter().map(String::as_str).collect();
            let candidates: Candidates = texts.iter().collect();
            for _ in 0..5 {
                let base = words[random.below(words.len())].clone();
                let input = random.misspelled(&base, letters);
                let expected = compared(&input, &texts);
                assert_eq!(
                    candidates.closest(&input).as_deref(),
                    expected,
                    "{input:?} と {texts:?}"
                );
                found += usize::from(expected.is_some());
            }
        }
        // どちらも答えなしで一致しただけにならないこと
        assert!(found > 10_000, "候補の見つかった組が {found} 件しかない");
    }
}
