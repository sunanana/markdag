// 線が文字を避ける (縦積みと枠ごとの向きの計画、作った図を見る 9/18 と関門の直す 6、9、10。design.md 7.6)。
// 向きつきの経路の図で、描いた線 (木の線、relations の線、集約に入る線、集約の 1 本) が
// ノードの文字、枠のラベル、×N の数の文字の上を通らないこと、×N が開閉の丸と重ならないこと、
// 上へ戻る線が始点の上の辺の中央から出て終点の下線の下で上向きの矢じりになることを、描いた svg で測る。
// 向きつきの経路を通らない図 (direction も join も chain の枠もない図) は 0.14.0 の描き方のまま (避けない) であることも見る。
// 下線と枠の辺は避ける対象ではないので測らない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る。
// 入力の Markdown は計画の確認用の見本と design/samples/ の写し
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { installInkBounds, type InkRect, type InkWindow } from "./ink-bounds";

const IIFE = resolve("dist/markdag.iife.js");
const VIEWPORT = { width: 1800, height: 1400 };
// 矩形を内側に縮める幅。線の端が辺に触れるだけのものは数えない
const INSET = 0.5;
// 上から下の線で矢じりを付ける線の先と、行き先の辺の間 (design.md 7.2)
const ARROW_GAP = 4;
// 開閉の丸の半径と、上から下の範囲で中心を下線から下げる割合 (design.md 7.3 と直す 1)
const FOLD_RADIUS = 6;
const FOLD_HANG = 0.7;
const TOL = 0.5;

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

const U7_NESTED_FRAME = md([
  "---",
  "title: 入れ子の枠の中から集約する",
  "markdag:",
  "    direction: TB",
  "    relations:",
  "        join:",
  "            - 設計/* --> 実装",
  "    groups:",
  "        dept:",
  "            label: 設計部",
  '            color: "#3B7DD8"',
  "            boundary: true",
  "        team:",
  "            label: 画面チーム",
  '            color: "#E0A100"',
  "            boundary: true",
  "            direction: LR",
  "            members:",
  "                - 設計/画面設計",
  "                - 設計/画面遷移",
  "---",
  "",
  "# 新機能",
  "",
  "## 設計 %dept",
  "### 画面設計",
  "### 画面遷移",
  "### API設計",
  "",
  "## 実装",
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

type Rect = { left: number; right: number; top: number; bottom: number };
interface Measured {
  // 線と文字の矩形の交わり (線のキー、文字の種類、文字)
  crossings: Array<{ line: string; kind: string; text: string }>;
  // ×N と開閉の丸の交わり
  badgeOnFold: Array<{ badge: string; fold: string }>;
  badges: string[];
  lines: number;
}

function iife(): string {
  if (!existsSync(IIFE))
    throw new Error(
      "dist/markdag.iife.js がない (npm run build を先に実行する)",
    );
  return readFileSync(IIFE, "utf8");
}

async function openBlank(page: Page): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await page.setContent(
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}</style></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
  );
  await page.addScriptTag({ content: iife() });
  await page.evaluate(() => (window as any).markdag.init());
  await page.evaluate(installInkBounds);
}

// 描いて、閉じる枝 (1 行目の文字) を閉じ、図を画面の左上に寄せる
async function draw(
  page: Page,
  source: string,
  fold: string[] = [],
): Promise<void> {
  await page.evaluate(
    async ({ source, fold }) => {
      const w = window as any;
      const settle = () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      w.__d?.destroy();
      w.__snapshot = null;
      const element = document.getElementById("a")!;
      w.__d = w.markdag.render(element, source, {
        animate: false,
        theme: "dark",
        onLayout: (snapshot: unknown) => (w.__snapshot = snapshot),
      });
      await document.fonts.ready;
      await settle();
      const view = w.__d.view;
      if (fold.length > 0) {
        const ids = fold.map(
          (label: string) =>
            view.nodes.find((node: any) => node.refText === label).id,
        );
        view.setFolded([...view.getFolded(), ...ids]);
        await settle();
      }
      const bounds = view.contentBounds();
      view.setTransform({ x: 40 - bounds.x, y: 40 - bounds.y, k: 1 });
      await settle();
    },
    { source, fold },
  );
}

// 描いた線を 1px ごとの点に分け、ノードの文字 (.mdag-content の中身の行の矩形)、枠のラベル (文字とロゴ)、×N の数の文字に入る点があるかを数える。
// ×N は自分の線も数える (自分の線の上に乗るのも重なり)
async function measure(page: Page): Promise<Measured> {
  return page.evaluate((inset) => {
    const element = document.getElementById("a")!;
    const { inkBounds } = window as unknown as InkWindow;
    const shrink = (rect: InkRect): Rect => ({
      left: rect.left + inset,
      right: rect.right - inset,
      top: rect.top + inset,
      bottom: rect.bottom - inset,
    });
    const hit = (rect: Rect, [x, y]: [number, number]) =>
      x > rect.left && x < rect.right && y > rect.top && y < rect.bottom;
    const meets = (a: Rect, b: Rect) =>
      Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
      Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
    const texts: Array<{ kind: string; text: string; rects: Rect[] }> = [];
    for (const content of element.querySelectorAll<HTMLElement>(
      ".mdag-node .mdag-content",
    )) {
      const range = document.createRange();
      range.selectNodeContents(content);
      const rects = [...range.getClientRects()]
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map(shrink);
      texts.push({
        kind: "ノードの文字",
        text: content.textContent?.trim() ?? "",
        rects,
      });
    }
    for (const label of element.querySelectorAll<SVGGraphicsElement>(
      ".mdag-frame-label, .mdag-frame-icon",
    )) {
      texts.push({
        kind: "枠のラベル",
        text: label.textContent ?? "",
        rects: [shrink(label.getBoundingClientRect())],
      });
    }
    const badges: Array<{ text: string; rect: Rect }> = [];
    for (const badge of element.querySelectorAll<SVGTextElement>(
      "text.mdag-edge-badge",
    )) {
      if (!badge.textContent) continue;
      const rect = shrink(inkBounds.text(badge));
      badges.push({ text: `${badge.dataset.key} ${badge.textContent}`, rect });
      texts.push({
        kind: "×N",
        text: `${badge.dataset.key} ${badge.textContent}`,
        rects: [rect],
      });
    }
    const crossings: Measured["crossings"] = [];
    const lines = [
      ...element.querySelectorAll<SVGPathElement>("path.mdag-edge[data-key]"),
    ].filter((path) => path.getAttribute("d"));
    for (const path of lines) {
      const ctm = path.getScreenCTM()!;
      const length = path.getTotalLength();
      const points: Array<[number, number]> = [];
      for (let at = 0; at <= length; at += 1) {
        const p = path.getPointAtLength(at);
        points.push([ctm.a * p.x + ctm.e, ctm.d * p.y + ctm.f]);
      }
      for (const text of texts) {
        if (text.rects.some((rect) => points.some((point) => hit(rect, point))))
          crossings.push({
            line: path.dataset.key!,
            kind: text.kind,
            text: text.text,
          });
      }
    }
    const badgeOnFold: Measured["badgeOnFold"] = [];
    for (const circle of element.querySelectorAll<SVGCircleElement>(
      "circle.mdag-fold",
    )) {
      const box = inkBounds.disc(circle);
      const stroke =
        Number.parseFloat(getComputedStyle(circle).strokeWidth) || 0;
      const outer = {
        left: box.left - stroke / 2,
        right: box.right + stroke / 2,
        top: box.top - stroke / 2,
        bottom: box.bottom + stroke / 2,
      };
      for (const badge of badges)
        if (meets(badge.rect, outer))
          badgeOnFold.push({
            badge: badge.text,
            fold: circle.dataset.id ?? "",
          });
    }
    return {
      crossings,
      badgeOnFold,
      badges: badges.map((badge) => badge.text),
      lines: lines.length,
    };
  }, INSET);
}

const AVOID_STATES: Array<{ name: string; source: string; fold?: string[] }> = [
  { name: "q/u6-cross", source: U6_CROSS },
  { name: "q/u6-mutual", source: U6_MUTUAL },
  { name: "q/u5-nested", source: U5_NESTED },
  { name: "q/u7-nested-frame", source: U7_NESTED_FRAME },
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
];

test.describe("線が文字を避ける @frames", () => {
  test.beforeEach(async ({ page }) => openBlank(page));

  for (const state of AVOID_STATES) {
    test(`@frames ${state.name}: 線がノードの文字、枠のラベル、×N の数の文字を通らない`, async ({
      page,
    }) => {
      await draw(page, state.source, state.fold);
      const measured = await measure(page);
      expect(measured.lines, "線を描いた").toBeGreaterThan(0);
      expect(measured.crossings, "線と文字の矩形の重なり").toEqual([]);
    });
  }

  for (const state of AVOID_STATES.filter((item) => item.fold)) {
    test(`@frames ${state.name}: ×N の数の文字が開閉の丸と重ならない`, async ({
      page,
    }) => {
      await draw(page, state.source, state.fold);
      const measured = await measure(page);
      expect(measured.badges.length, "×N が出ている").toBeGreaterThan(0);
      expect(measured.badgeOnFold, "×N と開閉の丸の重なり").toEqual([]);
    });
  }

  test("@frames q/u6-mutual: 上へ戻る線 b2 → a2 は b2 の上の辺の中央から出て、a2 の下線の下で上向きの矢じりになる", async ({
    page,
  }) => {
    await draw(page, U6_MUTUAL);
    const result = await page.evaluate(() => {
      const w = window as any;
      const view = w.__d.view;
      const idOf = (label: string) =>
        view.nodes.find((node: any) => node.refText === label).id as number;
      const [b2, a2] = [idOf("b2"), idOf("a2")];
      const rects = w.__snapshot.rects as Map<
        number,
        { x: number; y: number; width: number; height: number }
      >;
      const children = (id: number) =>
        view.nodes.filter((node: any) => node.parent === id).length;
      const path = document.querySelector<SVGPathElement>(
        `#a path.mdag-edge[data-key$=":${b2}>${a2}"]`,
      )!;
      const length = path.getTotalLength();
      const at = (value: number) => {
        const p = path.getPointAtLength(value);
        return [p.x, p.y] as [number, number];
      };
      return {
        source: rects.get(b2)!,
        target: rects.get(a2)!,
        targetHasChildren: children(a2) > 0,
        start: at(0),
        afterStart: at(Math.min(2, length)),
        end: at(length),
        beforeEnd: at(Math.max(0, length - 2)),
        marker: path.getAttribute("marker-end"),
      };
    });
    const { source, target } = result;
    const below =
      target.y +
      target.height +
      (result.targetHasChildren ? FOLD_RADIUS * FOLD_HANG + FOLD_RADIUS : 0) +
      ARROW_GAP;
    // 始点: b2 の上の辺の中央から上へ出る
    expect(
      Math.abs(result.start[0] - (source.x + source.width / 2)),
      "始点の x = b2 の中央",
    ).toBeLessThanOrEqual(TOL);
    expect(
      Math.abs(result.start[1] - source.y),
      "始点の y = b2 の上の辺",
    ).toBeLessThanOrEqual(TOL);
    expect(result.afterStart[1], "始点から上へ出る").toBeLessThan(
      result.start[1],
    );
    // 終点: a2 の下線の中央 (開閉の丸があれば丸の下の端) の ARROW_GAP 下。下から上へ入る
    expect(
      Math.abs(result.end[0] - (target.x + target.width / 2)),
      "終点の x = a2 の中央",
    ).toBeLessThanOrEqual(TOL);
    expect(
      Math.abs(result.end[1] - below),
      "終点の y = a2 の下線 (丸の下の端) + ARROW_GAP",
    ).toBeLessThanOrEqual(TOL);
    expect(result.beforeEnd[1], "終点へ下から入る").toBeGreaterThan(
      result.end[1],
    );
    expect(
      Math.abs(result.beforeEnd[0] - result.end[0]),
      "終点の手前は縦 (矢じりが上を向く)",
    ).toBeLessThan(Math.abs(result.beforeEnd[1] - result.end[1]));
    expect(result.marker, "矢じりがある").toBeTruthy();
  });
});

test.describe("向きつきの経路を通らない図は 0.14.0 の描き方のまま @frames", () => {
  test.beforeEach(async ({ page }) => openBlank(page));

  const cases: Array<{ name: string; source: string; crossesText?: string }> = [
    { name: "q/u6-mutual から direction を外した図", source: LR_MUTUAL_FRAMES },
    {
      name: "q/u6-cross から direction を外した図",
      source: LR_CROSS_FRAMES,
      crossesText: "API設計",
    },
    { name: "閉じた枝の数が出る図", source: LR_BADGE },
  ];
  for (const item of cases) {
    test(`@frames ${item.name}: 線は下線の右端から下線の左端への曲線 1 本、ラベルは枠の左上、×N は線の中点の上`, async ({
      page,
    }) => {
      await draw(page, item.source);
      const result = await page.evaluate(() => {
        const w = window as any;
        const view = w.__d.view;
        const snapshot = w.__snapshot;
        const rects = snapshot.rects as Map<
          number,
          { x: number; y: number; width: number; height: number }
        >;
        const lines = [
          ...document.querySelectorAll<SVGPathElement>(
            "#a path.mdag-edge[data-key]",
          ),
        ].map((path) => ({
          key: path.dataset.key!,
          d: path.getAttribute("d"),
        }));
        const expected = (view.edges as any[]).map((placed) => {
          const s = rects.get(placed.edge.source)!;
          const t = rects.get(placed.edge.target)!;
          const [sx, sy, tx, ty] = [
            s.x + s.width,
            s.y + s.height,
            t.x,
            t.y + t.height,
          ];
          const mx = (sx + tx) / 2;
          return {
            suffix: `:${placed.edge.source}>${placed.edge.target}`,
            d: `M${sx},${sy}C${mx},${sy} ${mx},${ty} ${tx},${ty}`,
            direction: placed.direction ?? null,
            ends: [sx, sy, tx, ty],
          };
        });
        const frames = [
          ...document.querySelectorAll<SVGRectElement>("#a rect.mdag-frame"),
        ].map((rect, index) => ({
          x: Number(rect.getAttribute("x")),
          y: Number(rect.getAttribute("y")),
          labelX: Number(
            document
              .querySelectorAll<SVGTextElement>("#a text.mdag-frame-label")
              [index]?.getAttribute("x"),
          ),
          labelY: Number(
            document
              .querySelectorAll<SVGTextElement>("#a text.mdag-frame-label")
              [index]?.getAttribute("y"),
          ),
        }));
        const badges = [
          ...document.querySelectorAll<SVGTextElement>(
            "#a text.mdag-edge-badge",
          ),
        ]
          .filter((badge) => badge.textContent)
          .map((badge) => ({
            key: badge.dataset.key!,
            x: Number(badge.getAttribute("x")),
            y: Number(badge.getAttribute("y")),
            anchor: getComputedStyle(badge).textAnchor,
          }));
        return {
          lines,
          expected,
          frames,
          badges,
          nodeDirections: view.nodeDirections.size,
          aggregates: view.aggregates?.length ?? 0,
        };
      });
      expect(result.nodeDirections, "向きつきの経路を通らない").toBe(0);
      expect(result.aggregates).toBe(0);
      for (const line of result.lines) {
        const expected = result.expected.find((item) =>
          line.key.endsWith(item.suffix),
        );
        expect(expected, `${line.key} の PlacedEdge`).toBeTruthy();
        expect(
          expected!.direction,
          `${line.key} の PlacedEdge に direction がない`,
        ).toBeNull();
        expect(line.d, `${line.key} の d は 0.14.0 の式`).toBe(expected!.d);
      }
      for (const frame of result.frames)
        expect(
          frame.labelX - frame.x,
          "枠のラベルは左上 (FRAME_LABEL_INSET = 6)",
        ).toBeCloseTo(6, 5);
      for (const badge of result.badges) {
        const ends = result.expected.find((item) =>
          badge.key.endsWith(item.suffix),
        )!.ends;
        expect(badge.x, `${badge.key} の ×N は線の両端の中点`).toBeCloseTo(
          (ends[0]! + ends[2]!) / 2,
          5,
        );
        expect(badge.y, `${badge.key} の ×N は中点の 4 上`).toBeCloseTo(
          (ends[1]! + ends[3]!) / 2 - 4,
          5,
        );
        expect(badge.anchor).toBe("middle");
      }
      if (item.crossesText) {
        // 0.14.0 で線が文字を通る形は、書かない図では避けずにそのまま
        const measured = await measure(page);
        expect(
          measured.crossings.some(
            (crossing) =>
              crossing.kind === "ノードの文字" &&
              crossing.text === item.crossesText,
          ),
          `${item.crossesText} の文字を通る線が残る`,
        ).toBe(true);
      }
    });
  }
});
