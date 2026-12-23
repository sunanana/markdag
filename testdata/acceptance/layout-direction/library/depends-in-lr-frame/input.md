---
title: 表3 depends (同じ枠の兄弟) b
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 設計/画面 --> 設計/API
            - 実装/フロント --> 実装/バック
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
### API

## 実装 %build
### フロント
### バック

## 公開
