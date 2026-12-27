// モデルの層。frontmatter の検査、relations と groups と tags の解決、フックの宣言の読み取りを行い、
// 診断つきのグラフ (GraphModel) を組み立てる。

pub(crate) mod cycle_check;
pub mod hooks_decl;
pub mod icon_uses;
pub mod icons;
mod line_breaks;
pub mod locator;
// 写し先の名前は manifest の表どおり (model.ts → model/model.rs)
#[allow(clippy::module_inception)]
pub mod model;
mod nearest;
mod reference_index;
pub(crate) mod scalar_keys;
pub mod schema;
pub mod tags;
pub mod util;
