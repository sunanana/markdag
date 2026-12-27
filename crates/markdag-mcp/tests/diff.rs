// diff_markdag の結合試験。コマンドと同じ report の結果と突き合わせる: 既定は文字だけ、json: true は JSON だけを返すこと、
// 外のファイルの中身を引数で受けること、ツールの一覧に出る説明と引数の形。差分の中身は markdag-core の試験が見る。
use std::fs;
use std::path::Path;

use indexmap::IndexMap;
use markdag_core::diff::format::report;
use markdag_core::diff::types::DiffInput;
use markdag_core::parse::parse_yaml;
use markdag_mcp::server::MarkdagServer;
use rmcp::model::{CallToolRequestParams, CallToolResult, Tool};
use rmcp::service::RunningService;
use rmcp::{RoleClient, ServiceError, ServiceExt};
use serde_json::{Map, Value, json};

type Client = RunningService<RoleClient, ()>;

async fn connect() -> Client {
    let (server_transport, client_transport) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        let service = MarkdagServer::new().serve(server_transport).await;
        let _ = service.expect("サーバーが初期化できる").waiting().await;
    });
    ().serve(client_transport)
        .await
        .expect("クライアントが初期化できる")
}

async fn try_call(client: &Client, arguments: Value) -> Result<CallToolResult, ServiceError> {
    let arguments: Map<String, Value> = arguments.as_object().expect("引数はオブジェクト").clone();
    let request = CallToolRequestParams::new("diff_markdag").with_arguments(arguments);
    client.call_tool(request).await
}

async fn call(client: &Client, arguments: Value) -> CallToolResult {
    try_call(client, arguments)
        .await
        .expect("tools/call が応答する")
}

fn text(result: &CallToolResult) -> &str {
    assert_eq!(result.content.len(), 1, "text の中身は 1 つ");
    let content = result.content[0].as_text();
    content
        .map(|content| content.text.as_str())
        .expect("text の中身")
}

fn example(name: &str) -> String {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../markdag-core/tests/fixtures/diff");
    fs::read_to_string(fixtures.join(name)).expect("見本を読める")
}

fn plain(source: &str) -> DiffInput {
    DiffInput {
        source: source.to_string(),
        ..DiffInput::default()
    }
}

#[tokio::test]
async fn the_default_answer_is_only_the_text_of_the_command() {
    let client = connect().await;
    let (base, next) = (example("before.md"), example("after.md"));
    let result = call(
        &client,
        json!({ "base": { "source": base }, "next": { "source": next } }),
    )
    .await;
    assert_eq!(text(&result), report(&plain(&base), &plain(&next), false));
    assert!(text(&result).starts_with("追加 1 / 削除 1 / 変更 3 / 移動 0 / "));
    assert_eq!(result.structured_content, None);
    assert_eq!(result.is_error, Some(false));

    let same = json!({ "base": { "source": base }, "next": { "source": base }, "json": false });
    assert_eq!(text(&call(&client, same).await), "差分はありません");
    client.cancel().await.expect("閉じられる");
}

#[tokio::test]
async fn json_is_what_the_command_prints_with_the_flag() {
    let client = connect().await;
    let (base, next) = (
        example("before.md"),
        format!("---\nx: .nan\n---\n{}", example("after.md")),
    );
    let arguments = json!({ "base": { "source": base }, "next": { "source": next }, "json": true });
    let result = call(&client, arguments).await;
    let expected: Value =
        serde_json::from_str(&report(&plain(&base), &plain(&next), true)).expect("JSON");
    assert_eq!(result.structured_content.as_ref(), Some(&expected));
    assert_eq!(
        expected["diff"]["frontmatter"][0],
        json!({ "path": ["x"], "to": null })
    );
    // 文字のほうにも同じ JSON だけが入り、読むための文字は混ざらない
    assert_eq!(
        serde_json::from_str::<Value>(text(&result)).expect("JSON"),
        expected
    );
    client.cancel().await.expect("閉じられる");
}

const REFERRING: &str = "---\nmarkdag:\n  types:\n    $ref: ./types.yaml\n  icons:\n    $ref: ./icons.yaml\n  tags:\n    keys:\n      level: { type: level }\n---\n# R\n\n- a :own: #level:1\n";
const TYPES: &str = "level: { type: integer, max: 3 }\n";
const ICONS: &str = "own: ./own.svg\n";

// コマンドがファイルから読む形
fn loaded(svg: Option<&str>) -> DiffInput {
    let yaml = |name: &str, text: &str| {
        let value = parse_yaml(text).expect("YAML");
        Some(IndexMap::from([(name.to_string(), value)]))
    };
    let logos = svg.map(|svg| ("./own.svg".to_string(), svg.to_string()));
    DiffInput {
        source: REFERRING.to_string(),
        types: yaml("./types.yaml", TYPES),
        icons: yaml("./icons.yaml", ICONS),
        logos: Some(logos.into_iter().collect()),
    }
}

#[tokio::test]
async fn external_files_are_taken_from_the_arguments() {
    let client = connect().await;
    let document = |svg: Value| {
        json!({
            "source": REFERRING,
            "types": { "./types.yaml": TYPES },
            "icons": { "./icons.yaml": { "own": "./own.svg" } },
            "logos": { "./own.svg": svg },
        })
    };
    let (old, new) = ("<svg/>", "<svg id='x'/>");
    let mut arguments = json!({ "base": document(json!(old)), "next": document(json!(new)) });
    let result = call(&client, arguments.clone()).await;
    let written = text(&result);
    assert_eq!(
        written,
        report(&loaded(Some(old)), &loaded(Some(new)), false)
    );
    assert!(
        written.contains("\n    ロゴ: own の絵が変わった\n"),
        "{written}"
    );
    assert!(!written.contains("診断"), "{written}");
    arguments["json"] = json!(true);
    let result = call(&client, arguments).await;
    let expected: Value =
        serde_json::from_str(&report(&loaded(Some(old)), &loaded(Some(new)), true)).expect("JSON");
    assert_eq!(result.structured_content, Some(expected));

    // null は読めなかったことで、渡さないのと同じ
    let unread = json!({ "base": document(json!(old)), "next": document(json!(null)) });
    assert_eq!(text(&call(&client, unread).await), "差分はありません");
    client.cancel().await.expect("閉じられる");
}

#[tokio::test]
async fn wrong_arguments_are_refused() {
    let client = connect().await;
    let document = json!({ "source": "# R\n" });
    for arguments in [
        json!({ "base": document }),
        json!({ "base": document, "next": "# R\n" }),
        json!({ "base": document, "next": { "types": {} } }),
        json!({ "base": document, "next": { "source": "# R\n", "logos": { "./a.svg": 1 } } }),
    ] {
        let answer = try_call(&client, arguments.clone()).await;
        let refused = answer
            .as_ref()
            .map_or(true, |result| result.is_error == Some(true));
        assert!(refused, "{arguments}: {answer:?}");
    }
    client.cancel().await.expect("閉じられる");
}

#[tokio::test]
async fn the_tool_is_listed_with_its_arguments() {
    let client = connect().await;
    let tools: Vec<Tool> = client
        .list_all_tools()
        .await
        .expect("tools/list が応答する");
    let tool = tools
        .iter()
        .find(|tool| tool.name == "diff_markdag")
        .expect("一覧にある");
    let description = tool.description.as_deref().expect("説明がある");
    assert!(description.contains("markdag diff"), "{description}");
    let schema = Value::Object(tool.input_schema.as_ref().clone());
    assert_eq!(schema["required"], json!(["base", "next"]));
    for side in ["base", "next"] {
        let document = &schema["properties"][side];
        assert_eq!(document["required"], json!(["source"]), "{schema}");
        for name in ["source", "types", "icons", "logos"] {
            assert!(
                document["properties"][name]["description"].is_string(),
                "{side}.{name}: {schema}"
            );
        }
    }
    assert!(schema["properties"]["json"].is_object());
    client.cancel().await.expect("閉じられる");
}
