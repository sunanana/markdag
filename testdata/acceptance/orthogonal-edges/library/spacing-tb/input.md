---
markdag:
    direction: TB
    groups:
        one:
            label: 1 重
            boundary: true
        outer:
            label: 外側
            boundary: true
        inner:
            label: 内側
            boundary: true
---

# 計画

## 甲
- 甲の子

## 乙
- 乙の一 %one
- 乙の二 %one

## 丙
- 丙の一 %outer %inner
- 丙の二 %outer %inner
- 丙の三 %outer
