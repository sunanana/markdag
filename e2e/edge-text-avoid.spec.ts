// 線が文字を避ける。ツリーの線、relations の線、集約に入る線、集約の 1 本のどれも、ノードの文字と下線、枠のラベル、×N、開閉の丸の
// 上を通らず、まわりに空き (左右 5px、上 1px、下 6px) を残す。ほかの線の決まり (横と縦だけ、枠の辺から離れる、など) も同じ図で見る。
// 図の形ごとに見ること:
//   下から上へ戻る線は、始点の下から出て、行き先の下の辺へ下から入る
//   閉じた枝の ×N は、その枝の線が出る丸のすぐ横にある
//   direction を書かない図も、同じ決まりで描く (0.14.0 の曲線は避けなかった)。枠のラベルは枠の左から 6px
// 入れ子の枠の図は e2e/edge-opposite-side.spec.ts と e2e/edge-frame-side.spec.ts が見る。
// 入力の Markdown は計画の確認用の見本と design/samples/ の写し。先に npm run build
import { expect, test } from "@playwright/test";
import {
  brokenRules,
  draw,
  entryOf,
  exitOf,
  foldOf,
  frameOf,
  lineOf,
  openDiagram,
} from "./ortho-lines";

const md = (lines: string[]): string => `${lines.join("\n")}\n`;

const U6_CROSS = md([
  "---",
  "title: 向きの違う枠をまたぐ線",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        chain:",
  "            - 設計 --> 実装",
  "        depends:",
  "            - 設計/API設計 --> 実装/バックエンド",
  "    groups:",
  "        design:",
  "            label: 設計チーム",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "            direction: LR",
  "        build:",
  "            label: 開発チーム",
  '            color: "#8A5FC2"',
  "            boundary: true",
  "            direction: TB",
  "---",
  "",
  "# 新機能",
  "",
  "## 設計 %design",
  "### 画面設計",
  "### API設計",
  "",
  "## 実装 %build",
  "### フロントエンド",
  "### バックエンド",
]);

const U6_MUTUAL = md([
  "---",
  "title: 枠どうしで互いに依存する",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        depends:",
  "            - 前工程/a1 --> 後工程/b1",
  "            - 後工程/b2 --> 前工程/a2",
  "    groups:",
  "        front:",
  "            label: 前工程",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "        back:",
  "            label: 後工程",
  '            color: "#8A5FC2"',
  "            boundary: true",
  "---",
  "",
  "# 枠どうしで互いに依存する",
  "",
  "## 前工程 %front",
  "### a1",
  "### a2",
  "",
  "## 後工程 %back",
  "### b1",
  "### b2",
]);

const U5_NESTED = md([
  "---",
  "title: 向きの違う入れ子の枠",
  "markdag:",
  "    direction: LR",
  "    groups:",
  "        dev:",
  "            label: 開発チーム",
  '            color: "#8A5FC2"',
  "            boundary: true",
  "            direction: TB",
  "        front:",
  "            label: 画面",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "            direction: LR",
  "---",
  "",
  "# 新機能",
  "",
  "## 実装 %dev",
  "### フロントエンド %front",
  "- 一覧画面",
  "- 登録画面",
  "### バックエンド",
  "- 検索API",
  "- 登録API",
  "",
  "## 公開",
]);

const D001_NESTED_TARGET = md([
  "---",
  "title: 行き先がトップレベルでない集約",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        join:",
  "            - 設計/* --> 公開/告知",
  "    groups:",
  "        design:",
  "            label: 設計チーム",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "---",
  "",
  "# 新機能",
  "",
  "## 設計 %design",
  "### 画面設計",
  "### API設計",
  "",
  "## 実装",
  "### 一覧画面",
  "",
  "## 公開",
  "### 告知",
  "### 本番反映",
]);

const D002_DOUBLE_STAR = md([
  "---",
  "title: 元の項目に共通の親そのものが入る",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        join:",
  "            - 設計/** --> 実装",
  "    groups:",
  "        design:",
  "            label: 設計チーム",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "---",
  "",
  "# 新機能",
  "",
  "## 設計 %design",
  "### 画面設計",
  "### API設計",
  "### DB設計",
  "",
  "## 実装",
]);

const RELEASE_BODY = [
  "# 新機能リリースの流れ",
  "",
  "## 要件定義",
  "",
  "## 設計 %design",
  "### 画面設計",
  "### API設計",
  "",
  "## 実装 %build",
  "### フロントエンド",
  "- [x] 一覧画面",
  "- [ ] 登録フォーム",
  "- [ ] テスト",
  "### バックエンド",
  "- [x] 検索API",
  "- [ ] 登録API",
  "- [ ] テスト",
  "",
  "## 検証 %qa",
  "- [ ] 結合テスト",
  "- [ ] 受入テスト",
  "",
  "## **公開**",
];

const releaseGroups = (direction: string | null): string[] =>
  [
    ["design", "設計チーム", "#3B7DD8"],
    ["build", "開発チーム", "#8A5FC2"],
    ["qa", "品質保証", "#E0A100"],
  ].flatMap(([id, label, color]) => [
    `        ${id}:`,
    `            label: ${label}`,
    `            color: "${color}"`,
    "            boundary: true",
    ...(direction ? [`            direction: ${direction}`] : []),
  ]);

// C-6 (design/samples/release-tb-c.md)
const C6 = md([
  "---",
  "title: 新機能リリースの流れ",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        chain:",
  "            - 要件定義 --> 設計",
  "        join:",
  "            - 設計/* --> 実装",
  "            - 実装/* --> 検証",
  "            - 検証/* --> 公開",
  "    groups:",
  ...releaseGroups(null),
  "---",
  "",
  ...RELEASE_BODY,
]);

// A-2 (design/samples/release-tb-lr.md)。枠のラベルを上から入る線の右へずらす形 (D-007)
const A2 = md([
  "---",
  "title: 新機能リリースの流れ",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        chain:",
  "            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開",
  "    groups:",
  ...releaseGroups("LR"),
  "---",
  "",
  ...RELEASE_BODY,
]);

// 確認用の見本 u9-fold-aggregate (閉じると ×2 が出る)
const U9_FOLD_AGGREGATE = md([
  "---",
  "title: 折りたたみで集約が消える",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        join:",
  "            - 実装/* --> 検証",
  "    groups:",
  "        build:",
  "            label: 開発チーム",
  '            color: "#8A5FC2"',
  "            boundary: true",
  "---",
  "",
  "# 新機能",
  "",
  "## 実装 %build",
  "### フロントエンド",
  "- 一覧画面",
  "- 登録画面",
  "",
  "## 検証",
]);

// ---- 向きつきの経路を通らない図 (0.14.0 のまま) ----

// q/u6-mutual から direction を外した図 (左から右。0.14.0 では relations が深さの制約になり、戻る線にならない)
const LR_MUTUAL_FRAMES = U6_MUTUAL.replace(
  "title: 枠どうしで互いに依存する",
  "title: 枠どうしで互いに依存する (書かない)",
).replace("    direction: TB\n", "");

// q/u6-cross から direction を外した図。chain は別のグループの見出しをつなぐので枠はまとまらない。0.14.0 では 設計 → 実装 の線が API設計 の文字を通る
const LR_CROSS_FRAMES = U6_CROSS.replace(/^ {4,}direction: (TB|LR)\n/gm, "");

// 閉じた枝の数 (×2) が出る direction を書かない図
const LR_BADGE = md([
  "---",
  "title: 閉じた枝の数 (書かない)",
  "markdag:",
  "    relations:",
  "        depends:",
  "            - 設計/画面設計 --> 実装",
  "            - 設計/API設計 --> 実装",
  "---",
  "",
  "# 新機能",
  "",
  "## 設計 <!-- markdag: fold -->",
  "### 画面設計",
  "### API設計",
  "",
  "## 実装",
]);

// ×N と、丸の縁の間
const BADGE_NEAR_MAX = 6;

const CASES: Array<{ name: string; source: string; fold?: string[] }> = [
  { name: "q/u6-cross", source: U6_CROSS },
  { name: "q/u6-mutual", source: U6_MUTUAL },
  { name: "q/u5-nested", source: U5_NESTED },
  { name: "q/d001-nested-target", source: D001_NESTED_TARGET },
  { name: "q/d002-double-star", source: D002_DOUBLE_STAR },
  {
    name: "C-6 のフロントエンドを閉じた状態",
    source: C6,
    fold: ["フロントエンド"],
  },
  {
    name: "q/u9-fold-aggregate のフロントエンドを閉じた状態",
    source: U9_FOLD_AGGREGATE,
    fold: ["フロントエンド"],
  },
  { name: "C-6 (開いた状態)", source: C6 },
  { name: "A-2 (D-007 のずらし)", source: A2 },
  { name: "q/u6-mutual から direction を外した図", source: LR_MUTUAL_FRAMES },
  { name: "q/u6-cross から direction を外した図", source: LR_CROSS_FRAMES },
  { name: "閉じた枝の数が出る図", source: LR_BADGE },
];

test.describe("線が文字を避ける @frames", () => {
  test.beforeEach(async ({ page }) => openDiagram(page));

  for (const { name, source, fold } of CASES) {
    test(`@frames ${name}: 線が文字、枠のラベル、×N、開閉の丸にかからず、線の決まりを破る所がない`, async ({
      page,
    }) => {
      expect(brokenRules(await draw(page, source, { fold }))).toEqual([]);
    });
  }

  for (const { name, source, fold } of CASES.filter((item) => item.fold)) {
    test(`@frames ${name}: ×N が 1 つ出て、閉じた枝の丸のすぐ横にある`, async ({
      page,
    }) => {
      const drawing = await draw(page, source, { fold });
      expect(drawing.badges).toHaveLength(1);
      const { box } = drawing.badges[0]!;
      const { x, y, reach } = foldOf(drawing, fold![0]!);
      const gap =
        Math.hypot(
          Math.max(box.left - x, 0, x - box.right),
          Math.max(box.top - y, 0, y - box.bottom),
        ) - reach;
      expect(gap, "丸の縁からの間").toBeLessThanOrEqual(BADGE_NEAR_MAX);
    });
  }

  test("@frames q/u6-mutual: 上へ戻る線 b2 → a2 は b2 の下から出て、a2 の下の辺の中央から右へ 12px の所へ、下から入る", async ({
    page,
  }) => {
    const drawing = await draw(page, U6_MUTUAL);
    const line = lineOf(drawing, "b2 → a2");
    expect(exitOf(drawing, line)).toBe("下 中央");
    expect(entryOf(drawing, line)).toBe("下 中央+12");
    expect(line.hasArrow, "矢じりがある").toBe(true);
  });
});

test.describe("direction を書かない図も、左から右の決まりで描く @frames", () => {
  test.beforeEach(async ({ page }) => openDiagram(page));

  for (const { name, source } of [
    { name: "q/u6-mutual から direction を外した図", source: LR_MUTUAL_FRAMES },
    { name: "q/u6-cross から direction を外した図", source: LR_CROSS_FRAMES },
    { name: "閉じた枝の数が出る図", source: LR_BADGE },
  ]) {
    test(`@frames ${name}: 線は下線の右の端から出て、ツリーは下線の左の端へ、矢印は題の高さで左から入る`, async ({
      page,
    }) => {
      const drawing = await draw(page, source);
      for (const line of drawing.lines) {
        expect(exitOf(drawing, line), line.name).toBe("右 下線");
        expect(entryOf(drawing, line), line.name).toBe(
          line.kind === "tree" ? "左 下線" : "左 題",
        );
      }
    });
  }

  test("@frames 枠のラベルは、枠の左から 6px の所の、枠の上にある", async ({
    page,
  }) => {
    for (const source of [LR_MUTUAL_FRAMES, LR_CROSS_FRAMES]) {
      const drawing = await draw(page, source);
      expect(drawing.frameLabels.length).toBeGreaterThan(0);
      for (const label of drawing.frameLabels) {
        const frame = frameOf(drawing, label.label);
        expect(label.left - frame.left, label.label).toBeCloseTo(6, 0);
        expect(label.bottom, label.label).toBeLessThanOrEqual(frame.top);
      }
    }
  });

  test("@frames 閉じた枝の数が出る図: ×2 は、設計 → 実装 の線の上側の、線の途中にある", async ({
    page,
  }) => {
    const drawing = await draw(page, LR_BADGE);
    const [badge, line] = [drawing.badges[0]!, lineOf(drawing, "設計 → 実装")];
    expect(drawing.badges).toHaveLength(1);
    expect(badge).toMatchObject({ key: line.key, text: "×2" });
    const [[startX, y], [endX]] = [line.points[0]!, line.points.at(-1)!];
    expect(badge.box.bottom, "線より上").toBeLessThan(y);
    expect(badge.box.left, "線の始まりより右").toBeGreaterThan(startX);
    expect(badge.box.right, "線の終わりより左").toBeLessThan(endX);
  });
});
