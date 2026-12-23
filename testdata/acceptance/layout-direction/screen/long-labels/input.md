---
title: 長いラベル b
markdag:
    direction: TB
    relations:
        chain:
            - 要件の整理と優先度の決定 --> 設計
            - 実装 --> 公開と告知のための準備作業
        join:
            - 設計/* --> 実装
    groups:
        design:
            label: 設計チーム (画面とAPIの設計をまとめて担当する人たち)
            color: "#3B7DD8"
            boundary: true
            direction: LR
        build:
            label: 開発チーム (フロントエンドとバックエンド)
            color: "#8A5FC2"
            boundary: true
            direction: LR
---

# 新機能

## 要件の整理と優先度の決定

## 設計 %design
### 一覧画面と登録画面のワイヤーフレームを描く
### API

## 実装 %build
### フロント
### バックエンドの検索APIと登録APIを作る

## 公開と告知のための準備作業
