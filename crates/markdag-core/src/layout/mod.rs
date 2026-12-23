// 配置の層。折りたたみを反映した射影、木の配置 (flextree の移植)、グループの枠 (frames)、
// 箱にした枠を 1 つの頂点として組む配置の木と、それらをつないで座標を確定する配置の流れを持つ。
// 向きつきの経路だけが使う、join の線の集約 (aggregate) と向きの範囲の木 (ranges)、
// 入る点と出る点を持つ錨つきの木 (anchored)、別の枠の見出しの下を渡る線の選び方 (headings) もここに置く。

pub mod aggregate;
pub mod anchored;
pub mod flextree;
pub mod frames;
pub mod headings;
// 写し先の名前は manifest の表どおり (layout.ts → layout/layout.rs)
#[allow(clippy::module_inception)]
pub mod layout;
pub mod pipeline;
pub mod placement;
pub mod project;
pub mod ranges;
