---
markdag:
    # 1 にすると、ルートを閉じた形で始める
    initialExpandLevel: 1
    edgeHighlight: false
    groupHighlight: false
    legend:
        position: bottom-right
    tags:
        display: click
    tasks:
        cycle: ['x', '?', 'x']
        dim: ['x']
    details:
        display: click
    rules:
        taskToggle:
            readonlyGroups:
                - nope
        fold:
            keepMilestonesOpen: true
    groups:
        g:
            label: G
---

# Root

## **Release** prep

## **a** and **b**

## **Milestone**

## Deep <!-- markdag: foldAll -->

- [x] c1 #k:v
    - c2
        - c3

## Plain %g

