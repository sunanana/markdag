---
title: 状態の表 上から下の図に左から右の枠
markdag:
    direction: TB
    groups:
        same:
            label: 準備チーム
            boundary: true
        side:
            label: 画面担当
        build:
            label: 開発チーム
            boundary: true
            direction: LR
    relations:
        depends:
            - 設計 --> 見積
---

# 新機能

## 準備 %same
### 調査
### 見積

## 設計
### 画面 %side
### API %side

## 実装 %build
- [ ] フロント
- [ ] バック

## 検証
- [ ] E2E
