// YAML の写像 1 つを読む間に出たスカラのキーの集合。重複キーの判定に使う。
// 等しさは解決した値の `===` なので、キーは型を区別して覚える。文字にした形で覚えると、`1` と `"1"` が混ざる写像で
// 重複を見落とすか、重複でないものを重複とみなす (文字にしたあとに同じになるキーをどう置くかは、値の読み取りの側の規則)
use std::collections::HashSet;

use crate::model::util::JsValue;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ScalarKey {
    Null,
    Undefined,
    Bool(bool),
    // f64 のビット。-0 は 0 にそろえてある
    Number(u64),
    String(String),
}

impl ScalarKey {
    // 自分とも等しくない値 (NaN、入れ物) は None
    fn of(value: &JsValue) -> Option<ScalarKey> {
        match value {
            JsValue::Null => Some(ScalarKey::Null),
            JsValue::Undefined => Some(ScalarKey::Undefined),
            JsValue::Bool(value) => Some(ScalarKey::Bool(*value)),
            JsValue::Number(value) if value.is_nan() => None,
            JsValue::Number(value) if *value == 0.0 => Some(ScalarKey::Number(0)),
            JsValue::Number(value) => Some(ScalarKey::Number(value.to_bits())),
            JsValue::String(value) => Some(ScalarKey::String(value.clone())),
            JsValue::Array(_) | JsValue::Object(_) => None,
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct ScalarKeys {
    seen: HashSet<ScalarKey>,
}

impl ScalarKeys {
    /// キーを加える。`===` で等しいキーがすでにあれば偽
    pub(crate) fn insert(&mut self, value: &JsValue) -> bool {
        ScalarKey::of(value).is_none_or(|key| self.seen.insert(key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::util::js_strict_equals;

    #[test]
    fn scalar_keys_agree_with_strict_equals() {
        let text = |value: &str| JsValue::String(value.to_string());
        let values = [
            JsValue::Null,
            JsValue::Undefined,
            JsValue::Bool(true),
            JsValue::Bool(false),
            JsValue::Number(0.0),
            JsValue::Number(-0.0),
            JsValue::Number(1.0),
            JsValue::Number(-1.0),
            JsValue::Number(f64::NAN),
            JsValue::Number(f64::INFINITY),
            JsValue::Number(f64::NEG_INFINITY),
            text(""),
            text("0"),
            text("1"),
            text("null"),
            text("true"),
            text("NaN"),
            JsValue::Array(Vec::new()),
            JsValue::Array(vec![JsValue::Number(1.0)]),
        ];
        for first in &values {
            for second in &values {
                let mut keys = ScalarKeys::default();
                assert!(keys.insert(first));
                assert_eq!(
                    !keys.insert(second),
                    js_strict_equals(first, second),
                    "{first:?} と {second:?}"
                );
            }
        }
    }
}
