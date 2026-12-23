---
title: 表4 集約の元の項目を閉じる c
markdag:
    direction: LR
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
            direction: TB
        build:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
            direction: TB
---

# 新機能

## 要件

## 設計 %design
### 画面
- 一覧
- 登録
### API

## 実装 %build
### フロント <!-- markdag: fold -->
- 一覧画面
- 登録画面
### バック
- 検索API
- 登録API

## 検証
