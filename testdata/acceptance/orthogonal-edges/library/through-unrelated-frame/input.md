---
markdag:
    relations:
        chain:
            - 設計 --> 実装 --> 確かめ
        depends:
            - 予約の項目 --> 本番に出す
            - 画面の絵 --> 案内を書く
    groups:
        design: {label: 設計チーム, color: "#3B7DD8", boundary: true}
        build: {label: 開発チーム, color: "#8A5FC2", boundary: true}
        qa: {label: 品質保証, color: "#E0A100", boundary: true}
        ops: {label: 運用チーム, color: "#3E9E8F", boundary: true}
---

# 予約サイトを作る

## 設計 %design
### 画面の絵
### 予約の項目

## 実装 %build
### 一覧の画面
### 登録の画面

## 確かめ %qa
### 触ってみる
### 直す

# 予約サイトを動かす

## 公開 %ops
### 本番に出す
### 案内を書く
