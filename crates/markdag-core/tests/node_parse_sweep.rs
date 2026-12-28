// 種を固定した乱数で、リストの入れ子、1 行に並ぶ印、続きの段落、引用、表、コード、画像、参照の定義、小見出しの混ざる文書と、
// 見出しの下にリスト、表、コード、画像、段落、名前のない見出し、印だけの見出しが並ぶ文書と、行の切れ端を字下げを変えて並べた文書を作り、
// 図のどのノードにも全部の操作を当てて、公開の関数だけで次を確かめる。
// - 断らない (操作の相手になれないことの断りは別)
// - 図に出ている字のうち、消えるのは消したノードのものだけで、足されるのは足したものだけ
// - 残る字の、図での先祖は変わらない (動かしたノードの先祖は、移した先)
// - 残るリンクの行き先は変わらない
// - 操作の相手でないノードの本文、詳細、リンク先、折りたたみ、タスクの状態、印は変わらない
//   (markdag のキーを足す操作では、キーを足しただけの文書の読み方と比べる。1 行目からコードの項目は、コードのまま残る)
// 字は 1 つずつ違う `t<番号>` にして、どのノードの中身にあるかで追う。見出しの下の段落のように、項目に書き直すと図に出る字は `hidden` にして追わない。
use std::collections::{BTreeMap, BTreeSet};

use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::parse_document;
use markdag_core::types::{NodeTarget, OutlineNode};
use serde_json::{Value, json};

const KEYED: &str = "---\nmarkdag: {}\n---\n";

struct Random(u64);

impl Random {
    fn below(&mut self, count: usize) -> usize {
        // 線形合同法 (定数は Knuth の MMIX)
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap_or(0) % count
    }

    fn one_in(&mut self, count: usize) -> bool {
        self.below(count) == 0
    }
}

struct Writer {
    random: Random,
    next: usize,
    keyed: bool,
    blocks: bool,
    // 切り口と字下げで読み方が変わりやすい形も書くか
    tricky: bool,
}

impl Writer {
    fn token(&mut self) -> String {
        self.next += 1;
        format!("t{}", self.next)
    }

    fn name(&mut self) -> String {
        let name = self.plain_name();
        if self.tricky && self.random.one_in(6) {
            let all = ["", "All"][self.random.below(2)];
            return format!("{name} <!-- markdag: fold{all} -->");
        }
        name
    }

    fn plain_name(&mut self) -> String {
        let name = self.token();
        if self.tricky && self.random.one_in(5) {
            let label = ["dup", "own"][self.random.below(2)];
            return format!("[{name}][{label}]");
        }
        match self.random.below(9) {
            0 => format!("[{name}][link]"),
            1 => format!("[ ] {name}"),
            2 => format!("[x] {name}"),
            3 if self.keyed => format!("{name} #k:v"),
            4 if self.keyed => format!("{name} %g"),
            _ => name,
        }
    }

    // 読み方が変わりやすい項目の内容: 名前の前の参照の定義 (同じ名前のものも)、1 行目から始まるコード、詳細の中のリンク、
    // コードや表のすぐ下の段落、名前やそのすぐ下の行の HTML、印のあとの広い空白、字下げが深いので名前の続きに読まれる印
    fn tricky_content(&mut self) -> Vec<String> {
        let label = ["dup", "own"][self.random.below(2)];
        let text = self.token();
        match self.random.below(9) {
            0 => vec![format!("[{label}]: /{text}x"), self.name()],
            1 => vec![format!("[{label}]:"), format!("/{text}x"), self.name()],
            2 if !self.keyed => vec!["~~~".to_string(), format!("> {text}"), "~~~".to_string()],
            3 => vec![self.name(), format!("> [{text}][{label}]")],
            4 => {
                let below = self.token();
                let mut lines = vec![self.name()];
                lines.extend(match self.random.below(2) {
                    0 => ["~~~", text.as_str(), "~~~"].map(str::to_string).to_vec(),
                    _ => vec![String::new(), format!("> {text}"), String::new()],
                });
                lines.push(below);
                lines
            }
            5 => vec![self.name(), format!("<div>{text}</div>")],
            6 => vec![format!("<div>{text}</div>")],
            7 => {
                let gap = " ".repeat(4 + self.random.below(5));
                // キーのない文書では字下げのコードで、中の記法は、キーを足すと効く
                let name = if self.keyed { self.name() } else { text };
                vec![format!("{gap}{name}")]
            }
            8 => vec![self.name(), format!("     - {text}")],
            _ => vec![self.name()],
        }
    }

    // 空の項目の下の空行のあとに続く、項目の外の中身
    fn below_an_empty_item(&mut self, depth: usize) -> Vec<String> {
        let text = self.token();
        // 見出しの下のリストのあとの段落と、キーのない文書の引用は、図に出ない (見出しの下のリストは depth が 1 か 2)
        let plain = match depth {
            1 | 2 => "hidden".to_string(),
            _ => self.token(),
        };
        match self.random.below(6) {
            0 => vec![format!("| {text} |"), "| - |".to_string()],
            1 => vec![format!("    {text}"), format!("      {}", self.token())],
            2 => vec!["~~~".to_string(), format!("  {text}"), "~~~".to_string()],
            3 => self.list(3, 1),
            4 => vec![format!("> {plain}")],
            _ => vec![plain],
        }
    }

    // 項目の内容の行 (字下げを含まない)
    fn content(&mut self, depth: usize) -> Vec<String> {
        if self.tricky && self.random.one_in(4) {
            return self.tricky_content();
        }
        let mut lines = match self.random.below(if depth < 3 { 12 } else { 6 }) {
            0..=4 => vec![self.name()],
            5 => vec![String::new(), self.name()],
            6..=8 => self.list(depth + 1, 1),
            9 => {
                let mut lines = vec![String::new()];
                lines.extend(self.list(depth + 1, 2));
                lines
            }
            10 => {
                // すぐ次の行が印だけだと、定義の続きの字に読まれるので、空行をはさむ
                let mut lines = vec![format!("[inner{}]: /url", self.next), String::new()];
                lines.extend(self.list(depth + 1, 2));
                lines
            }
            _ if self.keyed => {
                let mut lines = vec!["%g".to_string()];
                lines.extend(self.list(depth + 1, 2));
                lines
            }
            _ => self.list(depth + 1, 2),
        };
        if self.blocks && self.random.one_in(3) {
            for _ in 0..=self.random.below(2) {
                lines.push(String::new());
                lines.extend(self.block());
            }
        }
        if depth < 3 && self.random.one_in(4) {
            lines.push(String::new());
            lines.extend(self.list(depth + 1, 2));
        }
        lines
    }

    // 項目の中の、続きの段落、引用、表、コード
    fn block(&mut self) -> Vec<String> {
        let text = self.token();
        match self.random.below(8) {
            0..=2 => vec![text],
            3 | 4 => vec![format!("> {text}")],
            // 引用のすぐ下の行。段落のあとなら引用の続き、見出しのあとなら引用の外
            5 => {
                let mark = ["", "# "][self.random.below(2)];
                vec![format!("> {mark}{text}"), self.token()]
            }
            6 => {
                let mut lines = vec![format!("| {text} |"), "| - |".to_string()];
                if self.random.one_in(2) {
                    lines.push("| 1 |".to_string());
                }
                lines
            }
            _ => {
                let mark = ["", "> "][self.random.below(2)];
                let fence = "```".to_string();
                vec![fence.clone(), format!("{mark}{text}"), fence]
            }
        }
    }

    fn list(&mut self, depth: usize, most: usize) -> Vec<String> {
        let marker = self.random.below(4);
        let start = [1, 2, 9][self.random.below(3)];
        let loose = self.random.one_in(5);
        let mut lines = Vec::new();
        for index in 0..=self.random.below(most) {
            let marker = match marker {
                0 | 1 => "- ".to_string(),
                2 => "* ".to_string(),
                _ => format!("{}. ", start + index),
            };
            if loose && index > 0 {
                lines.push(String::new());
            }
            for (at, line) in self.content(depth).into_iter().enumerate() {
                lines.push(match (at, line.is_empty()) {
                    (0, _) => format!("{marker}{line}").trim_end().to_string(),
                    (_, true) => String::new(),
                    (_, false) => format!("{}{line}", " ".repeat(marker.len())),
                });
            }
            if self.tricky && self.random.one_in(8) {
                lines.extend([marker.trim_end().to_string(), String::new()]);
                for line in self.below_an_empty_item(depth) {
                    lines.push(format!("{}{line}", " ".repeat(marker.len())));
                }
                break;
            }
        }
        lines
    }

    fn document(&mut self) -> String {
        let mut lines: Vec<String> = ["# R", "", "[link]: /url", ""].map(str::to_string).into();
        lines.extend(self.list(0, 3));
        for _ in 0..self.random.below(3) {
            let name = self.token();
            lines.extend([String::new(), format!("## {name}"), String::new()]);
            if self.random.one_in(2) {
                lines.extend(self.list(1, 2));
            }
        }
        let name = self.token();
        lines.extend([String::new(), format!("## {name}")]);
        let head = if self.keyed { KEYED } else { "" };
        format!("{head}{}\n", lines.join("\n"))
    }

    // 見出しの下のリストのすぐあとに、コードか表と段落が空行なしで続き、改行で終わらないことがある文書
    fn tricky_document(&mut self) -> String {
        let mut lines: Vec<String> = ["# R", ""].map(str::to_string).into();
        if self.random.one_in(2) {
            lines.extend(["[dup]: /front", ""].map(str::to_string));
        }
        for _ in 0..=self.random.below(2) {
            lines.extend(self.list(1, 3));
            if self.random.one_in(2) {
                let text = self.token();
                lines.extend(["~~~".to_string(), text, "~~~".to_string()]);
                match self.random.below(4) {
                    0 => lines.push("hidden".to_string()),
                    1 => lines.push(format!("    {}", self.token())),
                    2 => lines.extend([format!("| {} |", self.token()), "| - |".to_string()]),
                    _ => {}
                }
            }
            if self.random.one_in(2) {
                let name = self.token();
                lines.extend([String::new(), format!("## {name}"), String::new()]);
                if self.random.one_in(3) {
                    lines.extend(["[own]: /section", ""].map(str::to_string));
                }
            }
        }
        let head = if self.keyed { KEYED } else { "" };
        let ending = ["\n", ""][self.random.below(2)];
        format!("{head}{}{ending}", lines.join("\n"))
    }
}

impl Writer {
    // 見出しの名前。空、印だけ、番号や閉じの記号に見えるもの
    fn heading_name(&mut self) -> String {
        match self.random.below(12) {
            0 | 1 => String::new(),
            2 | 3 if self.keyed => "%g".to_string(),
            4 => format!("1. {}", self.token()),
            5 => format!("{} \\#", self.token()),
            6 => format!("[ ] {}", self.token()),
            _ => self.name(),
        }
    }

    // 見出しの下のブロック (前に空行を置く)
    fn section_block(&mut self, after_heading: bool) -> Vec<String> {
        let mut lines = vec![String::new()];
        match self.random.below(9) {
            0..=3 => {
                let depth = 1 + self.random.below(2);
                lines.extend(self.list(depth, 2));
            }
            4 => lines.extend([
                format!("| {} |", self.token()),
                "| - |".to_string(),
                "| 1 |".to_string(),
            ]),
            5 => lines.push(format!("![{}](i.png)", self.token())),
            6 => lines.extend(["```".to_string(), self.token(), "```".to_string()]),
            7 if self.keyed && after_heading => lines.push(format!("> {}", self.token())),
            7 => lines.push("> hidden".to_string()),
            _ => lines.push("hidden".to_string()),
        }
        lines
    }

    fn sections(&mut self) -> String {
        let mut lines: Vec<String> = Vec::new();
        if self.random.one_in(4) {
            lines.extend(["- hidden", "- - hidden", ""].map(str::to_string));
        }
        // 参照の定義は、見出しと一緒に消えないよう、最初の見出しより前に置く
        lines.extend(["[link]: /url".to_string(), String::new()]);
        lines.push(format!("# {}", self.token()));
        let mut level = 1;
        for _ in 0..2 + self.random.below(5) {
            level = match self.random.below(8) {
                0 => 1 + self.random.below(6),
                1..=4 => (level + 1).min(6),
                5 => level,
                _ => (level - 1).max(2),
            };
            let name = self.heading_name();
            lines.push(String::new());
            lines.push(
                format!("{} {name}", "#".repeat(level))
                    .trim_end()
                    .to_string(),
            );
            let mut after_heading = true;
            for _ in 0..self.random.below(4) {
                let block = self.section_block(after_heading);
                after_heading &= block.last().is_some_and(|line| line.starts_with('>'));
                lines.extend(block);
            }
        }
        let head = if self.keyed { KEYED } else { "" };
        format!("{head}{}\n", lines.join("\n"))
    }
}

impl Writer {
    // 行の切れ端を、字下げを変えながら並べた文書。余分な空行、タブの字下げ、字下げのない続きの行、いろいろな名前の参照の定義、改行のない終わり
    fn fragments(&mut self) -> String {
        const INDENTS: [&str; 10] = [
            "", "", "", "  ", "  ", "   ", "    ", "\t", "\t\t", "      ",
        ];
        let mut text = String::new();
        if self.random.one_in(2) {
            text.push_str(["# R\n", "# R\n\n"][self.random.below(2)]);
        }
        for _ in 0..2 + self.random.below(6) {
            let indent = INDENTS[self.random.below(INDENTS.len())];
            for line in self.fragment().split('\n') {
                text.push_str(&format!("{indent}{line}\n"));
            }
            for one_in in [3, 12] {
                if self.random.one_in(one_in) {
                    text.push('\n');
                }
            }
        }
        if self.random.one_in(7) {
            text.truncate(text.trim_end_matches('\n').len());
        }
        let head = if self.keyed {
            KEYED
        } else {
            ["", "", "---\ntitle: T\n---\n"][self.random.below(3)]
        };
        format!("{head}{text}")
    }

    fn fragment(&mut self) -> String {
        let (name, other) = (self.token(), self.token());
        // 大文字と小文字、`ß` と `SS`、逃がした `]` は、同じ名前に読まれることがある
        let label = ["r", "R", "q", "ß", "SS", "a\\]b"][self.random.below(6)];
        match self.random.below(44) {
            0..=2 => format!("- {name}"),
            3 => format!("1. {name}"),
            4 => format!("2. {name}"),
            5 => format!("9. {name}"),
            6 | 7 => "-".to_string(),
            8 => format!("- 1. {name}"),
            9 => format!("- - {name}"),
            10 => format!("- [ ] {name}"),
            11 => format!("- {name} <!-- markdag: fold -->"),
            12 => format!("- {name} #k:v"),
            13 => "- %g".to_string(),
            14 => format!("## {name}"),
            15 => format!("### {name} %g"),
            16 => "##".to_string(),
            17 | 18 => name,
            19 => format!("> {name}"),
            20 => format!("```\n{name}\n```"),
            21 => format!("~~~\n- {name}\n~~~"),
            22 => format!("    {name}"),
            23 => format!("| {name} | b |\n| - | - |"),
            24 => format!("![{name}](z.png)"),
            25 | 26 => format!("[{label}]: /{name}x"),
            27 => format!("- [{label}]: /{name}x"),
            28 => format!("- [{name}][{label}]"),
            29 => format!("[{name}][{label}]"),
            30 => format!("> [{label}]: /{name}x\n> {other}"),
            31 => "***".to_string(),
            32 => format!("<div>{name}</div>"),
            33 => format!("- > {name}"),
            34 => format!("- ```\n  {name}\n  ```"),
            35 => format!("- ~~~\n  {name}"),
            36 => format!("- # {name}"),
            37 => format!("- | {name} |\n  | - |"),
            38 => format!("{name}  \n{other}"),
            39 => format!("{name}\n==="),
            40 => format!("- {name}\n{other}"),
            41 => format!("-     {name}"),
            42 => format!("-\t{name}"),
            _ => format!("- <u>{name}</u>"),
        }
    }
}

fn tokens_of(html: &str) -> BTreeSet<String> {
    html.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| {
            word.strip_prefix('t')
                .is_some_and(|digits| digits.parse::<u32>().is_ok())
        })
        .map(str::to_string)
        .collect()
}

// 図の字 → 先祖のノードの字の全部
fn ancestors(nodes: &[OutlineNode]) -> BTreeMap<String, BTreeSet<String>> {
    let mut around: Vec<BTreeSet<String>> = Vec::with_capacity(nodes.len());
    let mut found = BTreeMap::new();
    for node in nodes {
        let mut above = BTreeSet::new();
        if let Some(parent) = node.parent.map(|parent| parent as usize - 1) {
            above.clone_from(&around[parent]);
            above.extend(tokens_of(&nodes[parent].html));
        }
        for token in tokens_of(&node.html) {
            found.insert(token, above.clone());
        }
        around.push(above);
    }
    found
}

fn squeezed(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

// 開きの字から閉じの字までを除いたもの
fn without(html: &str, open: &str, close: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(at) = rest.find(open) {
        out.push_str(&rest[..at]);
        let inside = &rest[at + open.len()..];
        rest = inside
            .find(close)
            .map_or("", |end| &inside[end + close.len()..]);
    }
    out + rest
}

// 比べる中身: 行の番号、段落を包む要素、コードの外の空白の数、詳細の印、並びから付く番号を除いた本文と、印と状態
fn content_of(node: &OutlineNode) -> String {
    let html = without(&node.html, " data-lines=\"", "\"").replace(" class=\"mdag-details\"", "");
    let mut words = Vec::new();
    let mut rest = html.as_str();
    while !rest.is_empty() {
        let (text, code) = rest.split_at(rest.find("<pre").unwrap_or(rest.len()));
        // ブロックを分けるために書くコメントは、図に出ない
        let text = ["<p>", "</p>", "<!-- -->"]
            .iter()
            .fold(text.to_string(), |text, tag| text.replace(tag, " "));
        words.extend(
            text.replace('<', " <")
                .split_whitespace()
                .map(str::to_string),
        );
        let end = code
            .find("</pre>")
            .map_or(code.len(), |end| end + "</pre>".len());
        // 閉じのない囲みのコードの終わりの空行は、あとに続く行で決まる
        let text = code[..end].trim_end_matches("</code></pre>");
        words.push(text.trim_end().to_string());
        rest = &code[end..];
    }
    words.retain(|word| !word.is_empty());
    if words.first().is_some_and(|word| {
        word.strip_suffix('.')
            .is_some_and(|digits| digits.parse::<u32>().is_ok())
    }) {
        words.remove(0);
    }
    let tags: Vec<&str> = node.tags.iter().map(|tag| tag.key.as_str()).collect();
    let task = node.task.as_ref().map(|task| task.state);
    format!(
        "{} fold {} {tags:?} {:?} {:?} {task:?}",
        words.join(" "),
        node.fold_hint,
        node.groups,
        node.ref_id
    )
}

// 図の字 (ノードの中で最初のもの) → ノードの中身
fn contents(nodes: &[OutlineNode]) -> BTreeMap<String, String> {
    let named = nodes.iter().filter_map(|node| {
        let token = tokens_of(&node.html).into_iter().next()?;
        Some((token, content_of(node)))
    });
    named.collect()
}

fn links(nodes: &[OutlineNode]) -> usize {
    nodes
        .iter()
        .map(|node| node.html.matches("href=\"/url\"").count())
        .sum()
}

fn applied(source: &str, op: &Value) -> Result<(String, Value), Value> {
    let typed = serde_json::from_value(op.clone()).expect("EditOp の JSON");
    let result = serde_json::to_value(edit_source(source, &typed)).expect("JSON にできる");
    if result["status"] != "edited" {
        return Err(result);
    }
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    let splices = result["splices"].as_array().expect("差し替えの列").clone();
    for splice in splices.iter().rev() {
        let start = splice["start"].as_u64().unwrap_or_default() as usize;
        let count = splice["deleteCount"].as_u64().unwrap_or_default() as usize;
        let written: Vec<String> = splice["lines"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|line| line.as_str().map(str::to_string))
            .collect();
        lines.splice(start..start + count, written);
    }
    Ok((lines.join("\n"), result))
}

// 名前の入力の初めの値にある字のうち、名前の変更で消えるもの。コードから始まる項目のコードの字は、名前の行の下に残る
fn label_of(source: &str, op: &Value) -> BTreeSet<String> {
    let target: NodeTarget =
        serde_json::from_value(op["node"].clone()).expect("NodeTarget の JSON");
    let facts = inspect_node(source, &target);
    let mut tokens = tokens_of(&facts.map(|facts| facts.label).unwrap_or_default());
    let nodes = parse_document(source).nodes;
    let node = nodes.iter().find(|node| f64::from(node.id) == target.id);
    let code = node.and_then(|node| node.html.split_once("<pre"));
    if let Some((above, code)) = code
        && tokens_of(above).is_empty()
    {
        let code = tokens_of(code.split("</pre>").next().unwrap_or_default());
        tokens.retain(|token| !code.contains(token));
    }
    tokens
}

// 操作の相手の、今の詳細の字
fn details_of(source: &str, op: &Value) -> BTreeSet<String> {
    let node = serde_json::from_value(op["node"].clone()).expect("NodeTarget の JSON");
    let details = inspect_node(source, &node).and_then(|facts| facts.details);
    tokens_of(&details.unwrap_or_default())
}

fn target(node: &OutlineNode) -> Value {
    json!({ "id": node.id, "refText": node.ref_text })
}

fn is_inside(nodes: &[OutlineNode], node: &OutlineNode, other: &OutlineNode) -> bool {
    let mut at = Some(node.id);
    while let Some(id) = at {
        if id == other.id {
            return true;
        }
        at = nodes[id as usize - 1].parent;
    }
    false
}

// 操作の相手になれないことの断り
const NOT_FOR_THIS_NODE: [&str; 5] = [
    "marker-line",
    "empty-name",
    "block-node",
    "root",
    "no-source-line",
];

// 1 つの操作を当てて、決まりに合わないことの一覧。dropped は、消すノードのもののほかに消える字
fn problems(
    source: &str,
    op: &Value,
    gone: &[&OutlineNode],
    dropped: &BTreeSet<String>,
    moved: Option<(&OutlineNode, &OutlineNode)>,
) -> Vec<String> {
    let before = parse_document(source).nodes;
    let (text, _) = match applied(source, op) {
        Ok(applied) => applied,
        Err(result) => {
            let code = result["reason"]["code"].as_str().unwrap_or_default();
            if result["status"] == "unchanged" || NOT_FOR_THIS_NODE.contains(&code) {
                return Vec::new();
            }
            return vec![format!("断った: {code}")];
        }
    };
    let after = parse_document(&text).nodes;
    let mut found = Vec::new();
    let in_gone = |node: &OutlineNode| gone.iter().any(|gone| is_inside(&before, node, gone));
    let gone_tokens: BTreeSet<String> = before
        .iter()
        .filter(|node| in_gone(node))
        .flat_map(|node| tokens_of(&node.html))
        .chain(dropped.iter().cloned())
        .collect();
    let (old, new) = (ancestors(&before), ancestors(&after));
    let kept: BTreeSet<&String> = old
        .keys()
        .filter(|token| !gone_tokens.contains(*token))
        .collect();
    let shown: BTreeSet<&String> = new.keys().collect();
    let added = op["label"].as_str().or(op["text"].as_str());
    let added = added.filter(|added| !added.is_empty());
    // キーを足す操作では、キーだけを足した文書の読み方とも比べる
    let has_key = |text: &str| text.starts_with("---") && text.contains("\nmarkdag:");
    let adds_key = !has_key(source) && has_key(&text);
    let keyed = adds_key.then(|| {
        let front = KEYED.trim_end_matches("---\n");
        let body = source.strip_prefix("---\n").unwrap_or("---\n");
        let keyed = if source.starts_with("---\n") {
            format!("{front}{body}")
        } else {
            format!("{KEYED}{source}")
        };
        parse_document(&keyed).nodes
    });
    let lost: Vec<_> = kept.difference(&shown).collect();
    // 印だけの項目は、キーを足すと字のない項目になり、下の行の読まれ方も変わる
    let has_marks = adds_key && source.contains(" %");
    if !lost.is_empty() && !has_marks {
        let by_key = keyed.as_ref().is_some_and(|keyed| {
            let left = ancestors(keyed);
            lost.iter().all(|token| !left.contains_key(**token))
        });
        let cause = if by_key { "キーで" } else { "" };
        found.push(format!("{cause}図から消えた字 {lost:?}"));
    }
    let extra: Vec<_> = shown
        .difference(&kept)
        .filter(|token| Some(token.as_str()) != added)
        .collect();
    if !extra.is_empty() {
        found.push(format!("残った字か増えた字 {extra:?}"));
    }
    if added.is_some_and(|added| !new.contains_key(added)) {
        found.push("足した字がない".to_string());
    }
    let (moved_tokens, target_tokens) = match moved {
        Some((node, to)) => (
            before
                .iter()
                .filter(|other| is_inside(&before, other, node))
                .flat_map(|node| tokens_of(&node.html))
                .collect(),
            tokens_of(&to.html),
        ),
        None => (BTreeSet::new(), BTreeSet::new()),
    };
    for (token, above) in &old {
        let Some(now) = new.get(token) else {
            continue;
        };
        if moved_tokens.contains(token) {
            if !target_tokens.is_subset(now) {
                found.push(format!("{token} が移した先の下にない"));
            }
            continue;
        }
        let expected: BTreeSet<_> = above.difference(&gone_tokens).cloned().collect();
        let now: BTreeSet<_> = now
            .iter()
            .filter(|token| Some(token.as_str()) != added)
            .cloned()
            .collect();
        if expected != now {
            found.push(format!("{token} の先祖が変わった {expected:?} → {now:?}"));
        }
    }
    let gone_links: usize = before
        .iter()
        .filter(|node| in_gone(node))
        .map(|node| links(std::slice::from_ref(node)))
        .sum();
    if op["kind"] != "renameNode" && links(&after) != links(&before) - gone_links {
        found.push("リンクの行き先が変わった".to_string());
    }
    // 操作の相手は、書き換えた所が違うので比べない。項目に書き直した見出しは、下にあったものを中身に取り込む
    let aimed: BTreeSet<u64> = [&op["node"], &op["parent"]]
        .into_iter()
        .chain(op["nodes"].as_array().into_iter().flatten())
        .filter_map(|target| target["id"].as_u64())
        .filter(|id| op["kind"] != "moveNode" || Some(*id) == op["node"]["id"].as_u64())
        .filter(|_| {
            !matches!(
                op["kind"].as_str(),
                Some("addChild" | "addSibling" | "addSiblingBefore")
            )
        })
        .collect();
    let is_aimed = |node: &OutlineNode| {
        aimed.contains(&u64::from(node.id))
            || moved.is_some_and(|(node_moved, _)| is_inside(&before, node, node_moved))
    };
    let read = contents(&before);
    let (mut changed, mut as_text) = (BTreeSet::new(), BTreeMap::new());
    if let Some(keyed) = keyed {
        // 見出し、引用、表、HTML から始まる項目は文字に、行の終わりの `#key` などは印に、引用は詳細に、キーを足すと変わってよい
        let lines: Vec<&str> = source.split('\n').collect();
        let becomes_text = |node: &&OutlineNode| {
            let line = node.lines.as_ref().map(|lines| lines.start as usize);
            let line = line.and_then(|line| lines.get(line)).copied();
            let line = line.unwrap_or_default().trim_start();
            let is_mark = |c: char| c.is_ascii_digit() || " \t-+*.)".contains(c);
            let starts_with_block = line.starts_with(is_mark)
                && (line.trim_start_matches(is_mark)).starts_with(['#', '>', '|', '<']);
            starts_with_block
                || [" #", "%", "$", "<blockquote", "<div"]
                    .iter()
                    .any(|mark| node.html.contains(mark))
        };
        changed = before
            .iter()
            .filter(becomes_text)
            .flat_map(|node| tokens_of(&node.html))
            .collect();
        let keyed = contents(&keyed).into_iter();
        as_text.extend(keyed.filter(|(token, _)| changed.contains(token)));
    }
    let now = contents(&after);
    let untouched = before
        .iter()
        .filter(|node| !(in_gone(node) || is_aimed(node) || has_marks));
    for token in untouched.filter_map(|node| tokens_of(&node.html).into_iter().next()) {
        // 見出しの下の図に出ていなかった引用は、間にあったものがなくなるか、キーを足すと、見出しの詳細になる
        if let (Some(old), Some(new)) = (read.get(&token), now.get(&token))
            && old != new
            && as_text.get(&token) != Some(new)
            && !(changed.contains(&token) && tokens_of(old) == tokens_of(new))
            && !(adds_key
                && squeezed(old) == squeezed(&without(new, "<blockquote>", "</blockquote>")))
            && !new.contains("hidden")
        {
            let cause = if adds_key { "キーで" } else { "" };
            found.push(format!("{cause}{token} の中身が変わった {{{old} → {new}}}"));
        }
    }
    found
}

// 行頭の空白を、同じ桁のタブと空白にした文書
fn with_tabs(source: &str) -> String {
    let lines = source.split('\n').map(|line| {
        let body = line.trim_start_matches(' ');
        let width = line.len() - body.len();
        format!("{}{}{body}", "\t".repeat(width / 4), " ".repeat(width % 4))
    });
    lines.collect::<Vec<_>>().join("\n")
}

// 印だけが並んで区切り線に読まれる行 (`- * * *`)
fn has_break(line: &str) -> bool {
    let words: Vec<&str> = line.split_whitespace().rev().take(3).collect();
    matches!(words[..], [a, b, c] if a == b && b == c && matches!(a, "-" | "*"))
}

// 作る文書の数。環境変数 MARKDAG_SWEEP で増やせる
fn count() -> u64 {
    std::env::var("MARKDAG_SWEEP")
        .ok()
        .and_then(|count| count.parse().ok())
        .unwrap_or(20)
}

// どの文書でも成り立つ決まりの、合わないときの書き出し
const LOSSES: [&str; 4] = ["断った", "キーで", "図から消えた字", "足した字がない"];

fn sweep(first: u64, blocks: bool, tricky: bool, write: impl Fn(&mut Writer) -> String) {
    sweep_with(first, blocks, tricky, write, |_| true);
}

fn sweep_with(
    first: u64,
    blocks: bool,
    tricky: bool,
    write: impl Fn(&mut Writer) -> String,
    is_checked: impl Fn(&str) -> bool,
) {
    let mut failures: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut checked = 0;
    for seed in first..first + count() {
        for keyed in [true, false] {
            let mut writer = Writer {
                random: Random(seed * 7919 + 13),
                next: 0,
                keyed,
                blocks,
                tricky,
            };
            let source = write(&mut writer);
            let source = match seed % 3 {
                0 => source,
                1 => source.replace('\n', "\r\n"),
                _ => with_tabs(&source),
            };
            if source.lines().any(has_break) {
                continue;
            }
            let nodes = parse_document(&source).nodes;
            let mut check =
                |op: &Value, gone: &[&OutlineNode], moved: Option<(&OutlineNode, &OutlineNode)>| {
                    checked += 1;
                    let dropped = match op["kind"].as_str() {
                        Some("setDetails") => details_of(&source, op),
                        Some("renameNode") => label_of(&source, op),
                        _ => BTreeSet::new(),
                    };
                    let problems = problems(&source, op, gone, &dropped, moved).into_iter();
                    for problem in problems.filter(|problem| is_checked(problem)) {
                        let kind = op["kind"].as_str().unwrap_or_default();
                        let head = problem.split(['[', '{']).next().unwrap_or_default();
                        let head: String = head.chars().filter(|c| !c.is_ascii_digit()).collect();
                        failures
                            .entry(format!("{kind} {head}"))
                            .or_default()
                            .push(format!("{source:?}\n    {op}\n    {problem}"));
                    }
                };
            for node in nodes.iter().skip(1) {
                let one = target(node);
                check(
                    &json!({ "kind": "deleteNodes", "nodes": [one] }),
                    &[node],
                    None,
                );
                for kind in ["addSibling", "addSiblingBefore"] {
                    check(
                        &json!({ "kind": kind, "node": one, "label": "t900" }),
                        &[],
                        None,
                    );
                }
                check(
                    &json!({ "kind": "addChild", "parent": one, "label": "t900" }),
                    &[],
                    None,
                );
                check(
                    &json!({ "kind": "toggleTaskMark", "nodes": [one] }),
                    &[],
                    None,
                );
                check(
                    &json!({ "kind": "setTag", "nodes": [one], "key": "new", "value": null }),
                    &[],
                    None,
                );
                check(&json!({ "kind": "groupNodes", "nodes": [one] }), &[], None);
                check(
                    &json!({ "kind": "renameNode", "node": one, "label": "t900" }),
                    &[],
                    None,
                );
                for text in ["t900", ""] {
                    check(
                        &json!({ "kind": "setDetails", "node": one, "text": text }),
                        &[],
                        None,
                    );
                }
                let other = &nodes[1 + writer.random.below(nodes.len() - 1)];
                if other.id != node.id {
                    check(
                        &json!({ "kind": "deleteNodes", "nodes": [one, target(other)] }),
                        &[node, other],
                        None,
                    );
                }
                if !is_inside(&nodes, other, node) && node.parent != Some(other.id) {
                    check(
                        &json!({ "kind": "moveNode", "node": one, "parent": target(other) }),
                        &[],
                        Some((node, other)),
                    );
                }
            }
        }
    }
    println!("確かめた操作 {checked} 件");
    let mut report = String::new();
    for (name, cases) in &failures {
        let shortest = cases.iter().min_by_key(|case| case.len());
        report.push_str(&format!(
            "\n{name}: {} 件\n  {}\n",
            cases.len(),
            shortest.map_or("", String::as_str)
        ));
    }
    assert!(failures.is_empty(), "{checked} 件のうち{report}");
}

#[test]
fn operations_on_random_nested_lists() {
    sweep(0, false, false, Writer::document);
}

#[test]
fn operations_on_random_items_with_blocks() {
    sweep(100_000, true, false, Writer::document);
}

#[test]
fn operations_on_random_sections() {
    sweep(200_000, false, false, Writer::sections);
}

#[test]
fn operations_on_random_sections_with_blocks_in_items() {
    sweep(300_000, true, false, Writer::sections);
}

#[test]
fn operations_on_random_items_with_shapes_that_are_easily_misread() {
    sweep(400_000, false, true, Writer::tricky_document);
}

#[test]
fn operations_on_random_sections_with_shapes_that_are_easily_misread() {
    sweep(500_000, true, true, Writer::sections);
}

// 図に出ない引用や段落は、キーを足すか間のものがなくなると、見出しの詳細や項目の中身になって図に出るので、消えないことと断らないことだけを見る
#[test]
fn operations_on_random_line_fragments() {
    let is_checked = |problem: &str| LOSSES.iter().any(|head| problem.starts_with(head));
    sweep_with(600_000, false, false, Writer::fragments, is_checked);
}
