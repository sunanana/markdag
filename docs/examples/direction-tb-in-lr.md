---
title: 新機能リリースの流れ (工程を左から右に)
markdag:
    # 図全体は左から右。書かなくても LR になる
    direction: LR
    relations:
        chain:
            - 要件定義 --> 設計
        # X/* は X の配下の葉。1 行の join で同じノードへ集まる線は、枠の中の点で 1 本にまとまってから次の工程へ進む
        join:
            - 設計/* --> 実装
            - 実装/* --> 検証
            - 検証/* --> 公開
    groups:
        # グループの中だけ向きを変える。枠の中は上から下で、見出しの下に作業が並ぶ
        design:
            label: 設計チーム
            color: "#3B7DD8"
            boundary: true
            direction: TB
        build:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
            direction: TB
        qa:
            label: 品質保証
            color: "#E0A100"
            boundary: true
            direction: TB
---

# 新機能リリースの流れ

## 要件定義

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
- [x] 一覧画面
- [ ] 登録フォーム
- [ ] テスト
### バックエンド
- [x] 検索API
- [ ] 登録API
- [ ] テスト

## 検証 %qa
- [ ] 結合テスト
- [ ] 受入テスト

## **公開**
