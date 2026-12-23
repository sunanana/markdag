---
title: 表4 枠の根を閉じる b
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装
        join:
            - 実装/* --> 検証
    groups:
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
---

# 新機能

## 要件

## 設計 %design
### 画面
- 一覧
- 登録
### API

## 実装 <!-- markdag: fold --> %build
### フロント
- 一覧画面
- 登録画面
### バック
- 検索API
- 登録API

## 検証
