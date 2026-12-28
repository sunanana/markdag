---
title: 計画
limit: .inf
ratio: -.inf
markdag:
    types:
        $ref: ./types.yaml
    icons:
        $ref: ./icons.yaml
        old: ./logos/old.svg
        k8s: simple-icons:kubernetes
    tags:
        keys:
            priority: { type: priority }
            owner: { type: string, icon: person }
    groups:
        run: { label: 実行 }
        "2024": { label: 去年 }
        rest: { label: 残り }
    relations:
        depends:
            - 設計 --> 作る
            - 捨てたメモ --> 作る
---

# 計画

## 設計 %run

- [ ] 画面を "3 枚" 描く :gh: #priority:low
- 捨てたメモ :old: :k8s: #owner:sato
- ![図](./shots/old.png)

## 作る %rest

- 数式は $a + b$ のまま
- コード

  ```js
  const before = 1;
  ```

- <b>太字</b>の項目
    > 詳細は 1 行
