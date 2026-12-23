---
title: 表2 chain でまとめた枠 c
markdag:
    direction: LR
    relations:
        chain:
            - ブランチ --> 変更 --> レビュー --> ビルド --> テスト --> 公開
    groups:
        dev:
            label: 開発
            color: "#3B7DD8"
            boundary: true
            direction: TB
        ci:
            label: CI
            color: "#8A5FC2"
            boundary: true
            direction: TB
---

# リリース

## ブランチ %dev
## 変更 %dev
## レビュー %dev

## ビルド %ci
## テスト %ci

## 公開
