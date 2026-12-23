// 線が ×N の数の文字を通らない (縦積みと枠ごとの向きの計画、直す「large-project で線が ×N の文字を通らないようにする」。design.md 7.6 の 3)。
// docs/examples/large-project.md (direction は書かないが join と chain の枠があるので向きつきの経路の図。線はどれも左から右) で、
// 線 (path.mdag-edge) が自分のでない ×N の文字を通る数、線がノードの文字を通る数、×N どうしの重なりを描いた svg で数える。
// 数え方は計画の確かめの台本 (check-recheck-facts.mjs) と同じ: 文字の矩形を 0.5px 内側に縮め、線を 1px ごとの点に分けて、矩形の内側に入る点があるかを見る。
// 向きつきの経路を通らない図 (direction も join も chain の枠もない図) の ×N は、ほかの線が通っても 0.14.0 の位置のままであることも見る。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る。
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { installInkBounds, type InkRect, type InkWindow } from "./ink-bounds";

const IIFE = resolve("dist/markdag.iife.js");
const LARGE_PROJECT = readFileSync(
  resolve("docs/examples/large-project.md"),
  "utf8",
);
const VIEWPORT = { width: 1800, height: 1400 };
const INSET = 0.5;

// design.md 7.6 の 3 (左から右の線の ×N) の決まりで、どの候補も重なるときに残る数の見積り (テスト役が作業中の配置で候補を DOM から作って数えた値)。
// 始める前の dist で 14、作業中の dist で 23
const LARGE_PROJECT_BADGE_CROSSINGS_MAX = 4;
// 作業中の dist で線がノードの文字を通る数 (始める前の dist で 19)
const LARGE_PROJECT_NODE_CROSSINGS_MAX = 8;

const md = (lines: string[]): string => `${lines.join("\n")}\n`;

// direction も join も chain の枠もない図で、0.14.0 では 調査 → API の線が 設計 → 画面 の ×2 を通る
const NO_DIRECTION_CROSSED_BADGE = md([
  "---",
  "title: 閉じた枝の数に線が重なる (書かない)",
  "markdag:",
  "    relations:",
  "        depends:",
  "            - 設計/画面設計 --> 実装/画面",
  "            - 設計/API設計 --> 実装/画面",
  "            - 調査 --> 実装/API",
  "---",
  "",
  "# 新機能",
  "",
  "## 調査",
  "",
  "## 設計 <!-- markdag: fold -->",
  "### 画面設計",
  "### API設計",
  "",
  "## 実装",
  "### 画面",
  "### API",
]);

interface Counted {
  // 線が自分のでない ×N を通る組 (線のキー、×N のキーと文字)
  badgeCrossings: Array<{ line: string; badge: string }>;
  // 線が自分の両端でないノードの文字を通る組
  nodeCrossings: Array<{ line: string; node: string }>;
  // ×N どうしの文字の重なり
  badgeOverlaps: Array<[string, string]>;
  // ×N とノードの文字、開閉の丸の重なり
  badgeOnText: Array<{ badge: string; on: string }>;
  badges: number;
  lines: number;
  nodeDirections: number;
}

function iife(): string {
  if (!existsSync(IIFE))
    throw new Error(
      "dist/markdag.iife.js がない (npm run build を先に実行する)",
    );
  return readFileSync(IIFE, "utf8");
}

// font はノードの文字の書体、lang は ×N の「×」の書体が変わる言語
async function openBlank(
  page: Page,
  { font, lang = "ja" }: { font?: string; lang?: string } = {},
): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  const nodeFont = font ? `#a{--markdag-font:300 16px/20px ${font}}` : "";
  await page.setContent(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}${nodeFont}</style></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
  );
  await page.addScriptTag({ content: iife() });
  await page.evaluate(() => (window as any).markdag.init());
  await page.evaluate(installInkBounds);
}

async function draw(page: Page, source: string): Promise<void> {
  await page.evaluate(async (source) => {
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
    const bounds = view.contentBounds();
    view.setTransform({ x: 40 - bounds.x, y: 40 - bounds.y, k: 1 });
    await settle();
  }, source);
}

async function count(page: Page): Promise<Counted> {
  return page.evaluate((inset) => {
    const element = document.getElementById("a")!;
    type Rect = { left: number; right: number; top: number; bottom: number };
    const { inkBounds } = window as unknown as InkWindow;
    const shrink = (rect: InkRect): Rect => ({
      left: rect.left + inset,
      right: rect.right - inset,
      top: rect.top + inset,
      bottom: rect.bottom - inset,
    });
    const hit = (rect: Rect, [x, y]: [number, number]) =>
      x > rect.left && x < rect.right && y > rect.top && y < rect.bottom;
    const meet = (a: Rect, b: Rect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > inset &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > inset;
    const nodes: Array<{ id: number; label: string; rects: Rect[] }> = [];
    for (const content of element.querySelectorAll<HTMLElement>(
      ".mdag-node .mdag-content",
    )) {
      const id = Number(content.closest<HTMLElement>(".mdag-node")!.dataset.id);
      const range = document.createRange();
      range.selectNodeContents(content);
      const rects = [...range.getClientRects()]
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map(shrink);
      if (rects.length > 0)
        nodes.push({ id, label: content.textContent?.trim() ?? "", rects });
    }
    const badges = [
      ...element.querySelectorAll<SVGTextElement>("text.mdag-edge-badge"),
    ]
      .filter((badge) => badge.textContent)
      .map((badge) => ({
        key: badge.dataset.key!,
        text: `${badge.dataset.key} ${badge.textContent}`,
        rect: shrink(inkBounds.text(badge)),
      }));
    const badgeOverlaps: Counted["badgeOverlaps"] = [];
    for (let i = 0; i < badges.length; i += 1)
      for (let j = i + 1; j < badges.length; j += 1)
        if (meet(badges[i]!.rect, badges[j]!.rect))
          badgeOverlaps.push([badges[i]!.text, badges[j]!.text]);
    const badgeOnText: Counted["badgeOnText"] = [];
    const folds = [
      ...element.querySelectorAll<SVGCircleElement>("circle.mdag-fold"),
    ].map((circle) => {
      const box = inkBounds.disc(circle);
      const stroke =
        Number.parseFloat(getComputedStyle(circle).strokeWidth) || 0;
      return {
        id: circle.dataset.id ?? "",
        rect: {
          left: box.left - stroke / 2,
          right: box.right + stroke / 2,
          top: box.top - stroke / 2,
          bottom: box.bottom + stroke / 2,
        },
      };
    });
    for (const badge of badges) {
      for (const node of nodes)
        if (node.rects.some((rect) => meet(rect, badge.rect)))
          badgeOnText.push({ badge: badge.text, on: `node ${node.label}` });
      for (const fold of folds)
        if (meet(fold.rect, badge.rect))
          badgeOnText.push({ badge: badge.text, on: `fold ${fold.id}` });
    }
    const badgeCrossings: Counted["badgeCrossings"] = [];
    const nodeCrossings: Counted["nodeCrossings"] = [];
    const lines = [
      ...element.querySelectorAll<SVGPathElement>("path.mdag-edge[data-key]"),
    ].filter((path) => path.getAttribute("d"));
    for (const path of lines) {
      const key = path.dataset.key!;
      const ends = /^[a-z]+:(\d+)>(\d+)$/.exec(key);
      const ctm = path.getScreenCTM()!;
      const length = path.getTotalLength();
      const points: Array<[number, number]> = [];
      for (let at = 0; at <= length; at += 1) {
        const p = path.getPointAtLength(at);
        points.push([ctm.a * p.x + ctm.e, ctm.d * p.y + ctm.f]);
      }
      for (const node of nodes) {
        if (ends && (node.id === Number(ends[1]) || node.id === Number(ends[2])))
          continue;
        if (node.rects.some((rect) => points.some((point) => hit(rect, point))))
          nodeCrossings.push({ line: key, node: node.label });
      }
      for (const badge of badges)
        if (
          badge.key !== key &&
          points.some((point) => hit(badge.rect, point))
        )
          badgeCrossings.push({ line: key, badge: badge.text });
    }
    return {
      badgeCrossings,
      nodeCrossings,
      badgeOverlaps,
      badgeOnText,
      badges: badges.length,
      lines: lines.length,
      nodeDirections: (window as any).__d.view.nodeDirections.size,
    };
  }, INSET);
}

test.describe("線が ×N の数の文字を通らない (large-project) @frames", () => {
  test.beforeEach(async ({ page }) => {
    await openBlank(page);
    await draw(page, LARGE_PROJECT);
  });

  test(`@frames large-project: 線が自分のでない ×N の文字を通る数が ${LARGE_PROJECT_BADGE_CROSSINGS_MAX} 以下 (始める前 14、作業中 23)`, async ({
    page,
  }) => {
    const counted = await count(page);
    expect(counted.nodeDirections, "向きつきの経路の図").toBeGreaterThan(0);
    expect(counted.badges, "×N が出ている").toBeGreaterThan(0);
    expect(
      counted.badgeCrossings.length,
      `線が ×N を通る組: ${JSON.stringify(counted.badgeCrossings)}`,
    ).toBeLessThanOrEqual(LARGE_PROJECT_BADGE_CROSSINGS_MAX);
  });

  test("@frames large-project: 開発完了 と テスト完了 へ入る join の ×N はどの線も通らない (×7 の 7 を 通信と状態 → 開発完了 の線が通らない)", async ({
    page,
  }) => {
    const counted = await count(page);
    const keys = await page.evaluate(() => {
      const view = (window as any).__d.view;
      const idOf = (label: string) =>
        view.nodes.find((node: any) => node.refText === label).id as number;
      return {
        targets: [idOf("開発完了"), idOf("テスト完了")],
        example: `join:${idOf("画面実装")}>${idOf("開発完了")}`,
        crossing: `join:${idOf("通信と状態")}>${idOf("開発完了")}`,
      };
    });
    const intoTargets = counted.badgeCrossings.filter((crossing) =>
      keys.targets.some((id) =>
        new RegExp(`^join:[0-9]+>${id} `).test(crossing.badge),
      ),
    );
    expect(
      counted.badgeCrossings.filter(
        (crossing) =>
          crossing.line === keys.crossing &&
          crossing.badge.startsWith(`${keys.example} `),
      ),
      `${keys.crossing} の線が ${keys.example} の ×N を通らない`,
    ).toEqual([]);
    expect(intoTargets, "開発完了 と テスト完了 へ入る join の ×N を通る線").toEqual(
      [],
    );
  });

  test(`@frames large-project: 線がノードの文字を通る数が ${LARGE_PROJECT_NODE_CROSSINGS_MAX} を超えない (始める前 19、作業中 8)`, async ({
    page,
  }) => {
    const counted = await count(page);
    expect(counted.lines, "線を描いた").toBeGreaterThan(0);
    expect(
      counted.nodeCrossings.length,
      `線がノードの文字を通る組: ${JSON.stringify(counted.nodeCrossings)}`,
    ).toBeLessThanOrEqual(LARGE_PROJECT_NODE_CROSSINGS_MAX);
  });

  test("@frames large-project: ×N どうしの文字が重ならない", async ({
    page,
  }) => {
    const counted = await count(page);
    expect(counted.badges, "×N が出ている").toBeGreaterThan(0);
    expect(counted.badgeOverlaps, "×N どうしの重なり").toEqual([]);
  });

  test("@frames large-project: ×N がノードの文字と開閉の丸に重ならない", async ({
    page,
  }) => {
    const counted = await count(page);
    expect(counted.badges, "×N が出ている").toBeGreaterThan(0);
    expect(counted.badgeOnText, "×N とノードの文字、開閉の丸の重なり").toEqual(
      [],
    );
  });
});

// ノードの文字の幅が変わると列の位置が変わり、×N の幅が変わると要る場所が変わる。混み合う所の ×N が、どの幅でも空いた所に置かれること
const FONTS: Array<{ name: string; font?: string; lang?: string }> = [
  { name: "serif", font: "serif" },
  { name: "system-ui", font: "system-ui" },
  { name: "monospace", font: "monospace" },
  { name: "sans-serif、英語のページ", lang: "en" },
  { name: "serif、英語のページ", font: "serif", lang: "en" },
];

test.describe("文字の幅が違っても、×N が文字と開閉の丸に重ならない (large-project) @frames", () => {
  for (const { name, font, lang } of FONTS) {
    test(`@frames large-project (${name}): ×N がノードの文字、開閉の丸、ほかの ×N に重ならず、線が自分のでない ×N を通る数が ${LARGE_PROJECT_BADGE_CROSSINGS_MAX} 以下`, async ({
      page,
    }) => {
      await openBlank(page, { font, lang });
      await draw(page, LARGE_PROJECT);
      const counted = await count(page);
      expect(counted.badges, "×N が出ている").toBeGreaterThan(0);
      expect(
        counted.badgeOnText,
        "×N とノードの文字、開閉の丸の重なり",
      ).toEqual([]);
      expect(counted.badgeOverlaps, "×N どうしの重なり").toEqual([]);
      expect(
        counted.badgeCrossings.length,
        `線が ×N を通る組: ${JSON.stringify(counted.badgeCrossings)}`,
      ).toBeLessThanOrEqual(LARGE_PROJECT_BADGE_CROSSINGS_MAX);
    });
  }
});

test.describe("向きつきの経路を通らない図の ×N は 0.14.0 の位置のまま @frames", () => {
  test.beforeEach(async ({ page }) => openBlank(page));

  test("@frames direction も join も chain の枠もない図: ほかの線が通る ×N も線の両端の中点の 4 上、text-anchor は middle", async ({
    page,
  }) => {
    await draw(page, NO_DIRECTION_CROSSED_BADGE);
    const counted = await count(page);
    expect(counted.nodeDirections, "向きつきの経路を通らない").toBe(0);
    const result = await page.evaluate(() => {
      const w = window as any;
      const view = w.__d.view;
      const rects = w.__snapshot.rects as Map<
        number,
        { x: number; y: number; width: number; height: number }
      >;
      return [
        ...document.querySelectorAll<SVGTextElement>("#a text.mdag-edge-badge"),
      ]
        .filter((badge) => badge.textContent)
        .map((badge) => {
          const placed = (view.edges as any[]).find((item) =>
            badge.dataset.key!.endsWith(
              `:${item.edge.source}>${item.edge.target}`,
            ),
          );
          const s = rects.get(placed.edge.source)!;
          const t = rects.get(placed.edge.target)!;
          return {
            key: badge.dataset.key!,
            x: Number(badge.getAttribute("x")),
            y: Number(badge.getAttribute("y")),
            anchor: getComputedStyle(badge).textAnchor,
            mx: (s.x + s.width + t.x) / 2,
            my: (s.y + s.height + t.y + t.height) / 2,
          };
        });
    });
    expect(result.length, "×N が出ている").toBeGreaterThan(0);
    // 0.14.0 でほかの線がこの ×N を通る形 (避けない) であること
    expect(
      counted.badgeCrossings.length,
      "0.14.0 の位置でほかの線が ×N を通る",
    ).toBeGreaterThan(0);
    for (const badge of result) {
      expect(badge.x, `${badge.key} の ×N は線の両端の中点`).toBeCloseTo(
        badge.mx,
        5,
      );
      expect(badge.y, `${badge.key} の ×N は中点の 4 上`).toBeCloseTo(
        badge.my - 4,
        5,
      );
      expect(badge.anchor).toBe("middle");
    }
  });
});
