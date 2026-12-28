// markdag のコマンドラインの入口。markdag-core を直接呼び (wasm を通らない)、ファイルの読み書きはこの crate だけが行う。
// サブコマンドごとの処理は別のモジュールに置き、ここは引数の読み取りと終了コードの受け渡しだけを受け持つ。
// 引数の誤り (clap が知らせる) の終了コードは 2 で、docs/validation.md の「ファイルがない」と同じ扱いになる。
mod check;
mod diff;
mod document;
mod html;
mod parse;

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "markdag",
    version = markdag_core::VERSION,
    about = "markdag の文書を検査し、JSON や単体の HTML にする"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 文書を解析して診断を 1 件 1 行で出す。error があれば終了コード 1、ファイルを読めなければ 2
    Check {
        /// 検査する Markdown の文書
        file: PathBuf,
    },
    /// 解析の結果とグラフのモデルを JSON ({ "parsed": ..., "model": ... }) で stdout に出す
    Parse {
        /// 解析する Markdown の文書
        file: PathBuf,
        /// JSON で出す (今の出力の形はこれだけ)
        #[arg(long, required = true)]
        json: bool,
    },
    /// 単体で開ける HTML (ランタイムとスタイルシートを埋めたもの) を書き出す
    Html {
        /// 図にする Markdown の文書
        file: PathBuf,
        /// 書き出す先。省くと stdout
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// 2 つの文書を比べ、図と設定の違いを stdout に出す。違いがあっても終了コードは 0、文書を読めなければ 2
    Diff {
        /// 前の文書。- は標準入力 (前と後の片方だけ)
        base: PathBuf,
        /// 後の文書。- は標準入力 (前と後の片方だけ)
        next: PathBuf,
        /// 差分のデータを JSON ({ "diff": ..., "visible": ... }) で出す
        #[arg(long)]
        json: bool,
        /// 差分を描いた、単体で開ける HTML を書き出す先。stdout には何も出さない。書けなければ終了コード 2
        #[arg(long, value_name = "FILE", conflicts_with = "json")]
        html: Option<PathBuf>,
    },
}

fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Check { file } => check::run(&file),
        Command::Parse { file, json: _ } => parse::run(&file),
        Command::Html { file, output } => html::run(&file, output.as_deref()),
        Command::Diff {
            base,
            next,
            json,
            html,
        } => diff::run(&base, &next, json, html.as_deref()),
    }
}
