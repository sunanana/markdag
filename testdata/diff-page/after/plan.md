---
title: 計画 2
limit: .inf
ratio: 1.5
markdag:
    types:
        $ref: ./types.yaml
    icons:
        $ref: ./icons.yaml
        new: ./logos/new.svg
        k8s: simple-icons:kubernetes
    hooks:
        $ref: ./badge.js
    tags:
        keys:
            priority: { type: priority }
    groups:
        run: { label: 実行 }
        "2024": { label: 去年 }
        rest: { label: 残り }
        "7": { label: 週 }
    relations:
        depends:
            - 設計 --> 作る
            - 設計 --> 公開
---

# 計画

## 設計 %run

- [/] 画面を "5 枚" 描く :gh: #priority:high
- ![図](./shots/new.png)
- 新しい案 :new:

## 公開 %rest

- <b>太字</b>の項目
    > 詳細は 1 行
    > 続き </script> の文字

## 作る %rest

- 数式は $a - b$ のまま
- コード

  ```js
  const after = 1;
  ```
