---
title: 表3 集約しない join (始点 1 つ) b
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計
            - 実装 --> 公開
        join:
            - 設計/API --> 実装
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
