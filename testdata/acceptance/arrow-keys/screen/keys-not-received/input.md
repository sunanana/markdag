---
markdag:
    editor:
        mode: switch
        default: edit
    legend:
        display: false
    relations:
        depends:
            - 調査 --> 設計
            - 実装 --> テスト
    groups:
        dev:
            label: 開発
            boundary: true
---

# 企画

## 調査
- ユーザーインタビュー
- 競合の比較

## 設計
- 画面
- API

## 実装 %dev
- フロントエンド
- バックエンド

## テスト
- 単体テスト
- 結合テスト
