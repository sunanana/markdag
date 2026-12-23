---
title: 新機能リリースの流れ (工程を上から下に)
markdag:
    # 図全体は上から下。chain でつないだ工程が、上から順に 1 段ずつ並ぶ
    direction: TB
    relations:
        chain:
            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開
    groups:
        # グループの中だけ向きを変える。枠の中は左から右で、見出しの右に作業が並ぶ
        design:
            label: 設計チーム
            color: "#3B7DD8"
            boundary: true
            direction: LR
        build:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
            direction: LR
        qa:
            label: 品質保証
            color: "#E0A100"
            boundary: true
            direction: LR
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
