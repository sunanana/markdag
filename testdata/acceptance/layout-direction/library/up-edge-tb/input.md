---
title: 表3 閉路 (流れに逆らう線) a
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 実装/バック --> 設計/API
    groups:
        design:
            label: 設計チーム
            color: "#3B7DD8"
            boundary: true
        build:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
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
