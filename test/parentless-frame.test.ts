import { describe, expect, it } from "vitest";
import { buildModel, parseDocument } from "../src/index";
import type { LayoutInput } from "../src/layout/input-types";
import { layoutDocument, type DocumentLayout } from "../src/layout/layout";

// 親を含まずに兄弟だけを囲む枠の direction を、公開の包み (wasm の build_model と layout_document) を通して読む。
// 2026-12-22 の関門 9/13 の答え b で、作った図を見る 7/18 の決定 (関門の直す 4: 使わない + warning) を取り消した。
// 今の決まり: 親を含まない枠も書いた向きで枠の中を並べる (TB の枠なら兄弟は左から右)。warning direction-unused は出さず、
// モデルのグループに parentless は付かない (GUI の「向き」を無効にしない)。枠のないグループも同じ (AI の既定)。
// 前の決まりを見ていた期待は書き直した (records/deviations.md の P9-10、P9-11)。
// 配置の細部は Rust の試験 (crates/markdag-core/tests/parentless_direction.rs、parentless_frame.rs) が見る。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/u4-siblings-frame.md) の写し

function u4(boundary: boolean): string {
  return [
    "---",
    "title: 親を含まない枠 (同じ親の下の兄弟だけ)",
    "markdag:",
    "    direction: LR",
    "    groups:",
    "        app:",
    "            label: アプリ担当",
    '            color: "#3B7DD8"',
    ...(boundary ? ["            boundary: true"] : []),
    "            direction: TB",
    "---",
    "",
    "# 新機能",
    "",
    "## 実装",
    "### 一覧画面 %app",
    "### 登録画面 %app",
    "### 検索API",
    "### 登録API",
    "",
  ].join("\n");
}

function lay(source: string): {
  model: ReturnType<typeof buildModel>;
  layout: DocumentLayout;
  id: (label: string) => number;
} {
  const parsed = parseDocument(source);
  const model = buildModel(parsed.nodes, parsed.frontmatter, source);
  const input: LayoutInput = {
    name: "parentless-frame",
    nodes: parsed.nodes.map((node) => ({
      id: node.id,
      label: node.refText,
      width: [...node.refText].length * 8 + 16,
      height: 20 + (node.html.match(/\n/g)?.length ?? 0) * 14,
      groups: node.groups,
    })),
    treeEdges: parsed.nodes.flatMap((node) =>
      node.parent === null ? [] : [{ source: node.parent, target: node.id }],
    ),
    relations: model.relations,
    suppressRootLine: model.suppressRootLine,
    folded: [],
  };
  const layout = layoutDocument(
    input,
    model,
    model.direction === undefined ? {} : { direction: model.direction },
  );
  const id = (label: string): number => {
    const found = parsed.nodes.filter((node) => node.refText === label);
    expect(found, `「${label}」のノードがちょうど 1 つ`).toHaveLength(1);
    return found[0]!.id;
  };
  return { model, layout, id };
}

describe("親を含まない枠の direction (関門 9/13 の答え b)", () => {
  for (const [name, boundary, frames, deviation] of [
    ["枠のあるグループ", true, ["app"], "P9-10"],
    ["枠のないグループ", false, [], "P9-11"],
  ] as const) {
    it(`${name}: direction-unused は出ず、兄弟は枠の向き (TB) で左右に並ぶ (${deviation})`, () => {
      const { model, layout, id } = lay(u4(boundary));
      const unused = model.diagnostics.filter(
        (item) => item.code === "direction-unused",
      );
      expect(unused).toEqual([]);
      const app = model.groups.find((group) => group.id === "app")!;
      expect(Object.keys(app), "parentless は付かない").not.toContain(
        "parentless",
      );
      for (const label of ["一覧画面", "登録画面"])
        expect(layout.nodeDirections.get(id(label)) ?? "LR", label).toBe("TB");
      expect(layout.nodeDirections.get(id("検索API")) ?? "LR").toBe("LR");
      const list = layout.rects.get(id("一覧画面"))!;
      const form = layout.rects.get(id("登録画面"))!;
      expect(Math.abs(list.y - form.y)).toBeLessThanOrEqual(0.5);
      expect(form.x).toBeGreaterThanOrEqual(list.x + list.width - 0.5);
      expect(layout.frames.map((frame) => frame.group.id)).toEqual(frames);
    });
  }
});
