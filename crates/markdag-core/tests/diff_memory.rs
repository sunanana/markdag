// 差分の計算が使うメモリの山を、公開の入口と本番の上限で測る。大きなテーブルや候補の一覧を、大きさを確かめずに確保しないこと。
// 確保の量はプロセス全体で数えるので、ほかのテストと別のファイルに置き、1 つずつ実行する。
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use markdag_core::diff::types::{CodeOp, ContentPart, DiffInput, DocumentDiff, NodeDiff};
use markdag_core::diff::{Prepared, Remembered};

struct Counting;

static HELD: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

// SAFETY: 確保と解放は標準のアロケーターにそのまま渡し、量を数えるだけ
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let held = HELD.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        PEAK.fetch_max(held, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(pointer, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

const M: &str = "---\nmarkdag: {}\n---\n";
const MIB: usize = 1 << 20;
// テーブルと候補の一覧の上限 (32 MiB) に、語に分けた文字や差分のデータなど、ドキュメントの大きさに比例する分を足したもの
const MOST: usize = 36 * MIB;

fn input(source: String) -> DiffInput {
    DiffInput {
        source,
        ..DiffInput::default()
    }
}

// 読み終えた 2 つを比べる間に増えたメモリの山と、差分
fn compared(base: String, next: String) -> (usize, DocumentDiff) {
    let (base, next) = (input(base), input(next));
    let prepared = Prepared::of(&base, &next);
    let before = HELD.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let diff = prepared.compare();
    (PEAK.load(Ordering::Relaxed) - before, diff)
}

fn lines(count: usize, line: impl Fn(usize) -> String) -> Vec<String> {
    (0..count).map(line).collect()
}

// 中身の変わった 1 つのノードの、コードの行から戻した前と後
fn code_sides(node: &NodeDiff) -> (Vec<String>, Vec<String>) {
    let content = node.content.as_ref().expect("中身が変わった");
    let (mut base, mut next) = (Vec::new(), Vec::new());
    for part in &content.parts {
        let ContentPart::Code { lines, .. } = part else {
            continue;
        };
        for line in lines {
            let side = |skipped: markdag_core::diff::types::Op| -> String {
                (line.parts.iter().flatten())
                    .filter(|part| part.op != skipped)
                    .map(|part| part.text.as_str())
                    .collect()
            };
            let whole = || line.text.clone().expect("行の文字がある");
            match line.op {
                CodeOp::Equal => {
                    base.push(whole());
                    next.push(whole());
                }
                CodeOp::Delete => base.push(whole()),
                CodeOp::Insert => next.push(whole()),
                CodeOp::Change => {
                    base.push(side(markdag_core::diff::types::Op::Insert));
                    next.push(side(markdag_core::diff::types::Op::Delete));
                }
            }
        }
    }
    (base, next)
}

fn assert_code_is_compared(count: usize, limited: bool) {
    let base = lines(count, |at| format!("let value{at} = old;"));
    let next = lines(count, |at| format!("let value{at} = new;"));
    let document = |lines: &[String]| format!("# R\n\n```txt\n{}\n```\n", lines.join("\n"));
    let (peak, diff) = compared(document(&base), document(&next));
    println!("コード {count} 行: {:.1} MiB", peak as f64 / MIB as f64);
    assert!(peak <= MOST, "{count}: {peak}");
    assert_eq!(diff.limited, limited, "{count}");
    assert_eq!((diff.nodes.len(), diff.removed.len()), (1, 0));
    assert_eq!(code_sides(&diff.nodes[0]), (base, next), "{count}");
}

fn assert_words_are_compared(count: usize) {
    let name = |mark: char| lines(count, |at| format!("prefix{mark}{at:04}")).join(" ");
    let document = |mark: char| format!("# R\n\n- {}\n- b\n", name(mark));
    let (peak, diff) = compared(document('X'), document('Y'));
    println!("語 {count} 個: {:.1} MiB", peak as f64 / MIB as f64);
    assert!(peak <= MOST, "{count}: {peak}");
    assert_eq!((diff.summary.changed, diff.summary.added), (1, 0));
    // 1 行が長すぎて語を 1 つずつ比べられないときは、全体を消えたと足したにして知らせる
    assert_eq!(diff.limited, count > 8_000, "{count}");
}

// 名前が全部違い、子の名前が全部同じ親を並べたもの
fn assert_same_children_are_compared(parents: usize, children: usize, limited: bool) {
    let document = |name: &str| {
        let items = "    - 確認\n".repeat(children);
        let parents = lines(parents, |at| format!("- {name}{at}\n{items}"));
        format!("# R\n\n{}", parents.concat())
    };
    let (peak, diff) = compared(document("設計"), document("harbor"));
    println!(
        "親 {parents} 個に子 {children} 個ずつ: {:.1} MiB",
        peak as f64 / MIB as f64
    );
    assert!(peak <= MOST, "{parents}: {peak}");
    assert_eq!(diff.limited, limited, "{parents}");
    if !limited {
        assert_eq!(diff.summary.changed as usize, parents);
    }
}

// どの前の項目も、後のどの項目とも似ているもの
fn assert_alike_items_are_compared(count: usize, limited: bool) {
    let document = |name: &str| format!("{M}# R\n\n{}", format!("- {name}\n").repeat(count));
    let (peak, diff) = compared(document("設計"), document("設計後"));
    println!(
        "似た項目 {count} 個: {:.1} MiB、組 {} 個",
        peak as f64 / MIB as f64,
        diff.summary.changed
    );
    assert!(peak <= MOST, "{count}: {peak}");
    assert_eq!(diff.limited, limited, "{count}");
    // 上限に当たっても、候補を持てた項目は組になる
    let least = if limited { count / 2 } else { count };
    let changed = diff.summary.changed as usize;
    assert!((least..=count).contains(&changed), "{count}: {changed}");
}

// 違う語が count 個ある長い名前で、頭と終わりの共通の語を外すと、片方に columns 個の語だけが残るもの (0 なら何も残らない)。
// もう片方には、違う語が count 個以上残る
fn assert_one_sided_words_are_compared(count: usize, columns: usize) {
    // 漢字と異体字セレクターで 1 語
    let word = |at: usize| -> String {
        let letter = |code: usize| char::from_u32(code as u32).expect("文字");
        [letter(0x4e00 + at % 16_384), letter(0xfe00 + (at >> 14))]
            .iter()
            .collect()
    };
    let words = lines(count, word);
    let quarter = |at: usize| words[at * count / 4..(at + 1) * count / 4].concat();
    let siblings = lines(4, |at| format!("- {}\n", quarter(at))).concat();
    let all = words.concat();
    let few: String = (words[count / 2..count / 2 + columns].iter().rev())
        .map(String::as_str)
        .collect();
    let long = format!("# R\n\n{siblings}- X{}X\n", all.repeat(3));
    let short = format!("# R\n\n- Y{all}{few}Y\n");
    for (base, next) in [(&long, &short), (&short, &long)] {
        let (peak, diff) = compared(base.clone(), next.clone());
        println!(
            "違う語 {count} 個、残り {columns} 列: {:.1} MiB",
            peak as f64 / MIB as f64
        );
        // 長いドキュメントなので、1 語ずつに分けて持つ分 (原文の長さに比例する) を足す
        let most = MOST + 12 * (base.len() + next.len());
        assert!(peak <= most, "{count} {columns}: {peak} {most}");
        assert_eq!(
            diff.matches.len() + diff.removed.len(),
            if base == &long { 6 } else { 2 }
        );
        // 片側の語がなくなるなら、足りない語も粗くする所もなく、どれも組にならない
        if columns == 0 {
            let counts = (diff.summary.added, diff.summary.removed, diff.limited);
            let (added, removed) = if base == &long { (1, 5) } else { (5, 1) };
            assert_eq!(counts, (added, removed, false), "{count}");
        }
    }
}

// 名前どうしの点数を覚える所で、数えた大きさが、確保した大きさより小さくならず、上限も超えないこと
fn assert_remembered_scores_are_counted(base: u32, next: u32) {
    let before = HELD.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let remembered = Remembered::of(base, next);
    let held = HELD.load(Ordering::Relaxed) - before;
    let peak = PEAK.load(Ordering::Relaxed) - before;
    let (counted, all) = (remembered.counted() as usize, base as usize * next as usize);
    println!("点数 {base} × {next}: 数えた {counted}、確保した {held} (途中の山 {peak}) バイト");
    assert!(counted >= held, "{base} × {next}: {counted} {held}");
    assert!(peak <= 8 * MIB, "{base} × {next}: {peak}");
    // 上限に届かない大きさなら、全部を覚える
    assert!(
        remembered.len() == all || all * 4 > 7 * MIB,
        "{base} × {next}"
    );
}

// メモリの山はプロセス全体で数えるので、2 つのテストを同時に動かさない
static ALONE: Mutex<()> = Mutex::new(());

#[test]
fn tables_and_candidates_stay_within_the_memory_limit() {
    let _alone = ALONE.lock();
    for columns in [0, 1, 65] {
        assert_one_sided_words_are_compared(12_288, columns);
    }
    for (base, next) in [(1, 1), (1_000, 1_000), (1_448, 1_448), (40_000, 1)] {
        assert_remembered_scores_are_counted(base, next);
    }
    assert_code_is_compared(10_000, true);
    assert_words_are_compared(1_000);
    assert_words_are_compared(10_000);
    assert_alike_items_are_compared(1_448, false);
}

// 大きいものと、上限のすぐ手前とすぐ先。時間がかかるので、最適化したビルドで、名前を指定して実行する
#[test]
#[ignore = "大きいドキュメントを何度も比べるので時間がかかる"]
fn large_documents_stay_within_the_memory_limit() {
    let _alone = ALONE.lock();
    for columns in [0, 1, 2, 63, 64, 65] {
        assert_one_sided_words_are_compared(12_288, columns);
        assert_one_sided_words_are_compared(98_304, columns);
    }
    assert_code_is_compared(1_000, false);
    assert_code_is_compared(1_500, false);
    assert_same_children_are_compared(300, 100, false);
    assert_same_children_are_compared(3_000, 3, true);
    // 候補の一覧が上限に当たるすぐ手前と、すぐ先
    assert_alike_items_are_compared(2_868, false);
    assert_alike_items_are_compared(2_869, true);
    assert_alike_items_are_compared(4_000, true);
}
