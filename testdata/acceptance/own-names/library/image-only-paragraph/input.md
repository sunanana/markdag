---
title: 画像だけの段落
markdag:
    tags:
        display: always
---

# 画像だけの段落

## コメントと並ぶ
![a](x.png) <!-- c -->

## 文字と並ぶ
前の文字 ![b](x.png) 後ろの文字

## 大文字のタグ
文字 <IMG src="x.png">

## 似た名前のタグ
文字 <imgx src="x.png">

## リンクの中の画像
[![c](x.png)](https://example.com)

## 拒まれる URL の画像
![d](javascript:x)

## 拒まれるリンクの中の画像
[![e](x.png)](javascript:x)
