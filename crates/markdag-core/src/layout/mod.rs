// 配置の層。折りたたみを反映した射影、木の配置 (flextree の移植)、グループの枠 (frames)、
// 箱にした枠を 1 つの頂点として組む配置の木と、それらをつないで座標を確定する配置の流れを持つ。
// 向きつきの経路だけが使う、join の線の集約 (aggregate) と向きの範囲の木 (ranges)、
// 入る点と出る点を持つ錨つきの木 (anchored)、別の枠の見出しの下を渡る線の選び方 (headings) もここに置く。
// 端から全部を調べずに引くための表は、メンバーから枠を引くもの (member_sets)、枠から向きの範囲を引くもの (range_tables)、
// 場所から矩形を引くもの (rect_index)、配置を終えたノードと枠を引くもの (placed_lookup)、配置上の親子の上下を引くもの
// (layout_tree) に分ける。合流の行き先を移すときに、その近くの枠だけを作り直して箱のまま残るかを調べる部品は
// nearby_frames に置く。

pub mod aggregate;
pub mod anchored;
pub mod flextree;
pub mod frames;
pub mod headings;
// 写し先の名前は manifest の表どおり (layout.ts → layout/layout.rs)
#[allow(clippy::module_inception)]
pub mod layout;
mod layout_tree;
mod member_sets;
mod nearby_frames;
pub mod pipeline;
mod placed_lookup;
pub mod placement;
pub mod project;
mod range_tables;
pub mod ranges;
mod rect_index;
