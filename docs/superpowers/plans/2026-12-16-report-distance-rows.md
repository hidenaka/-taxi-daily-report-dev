# Report Distance Rows Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to execute the steps below with verification checkpoints.

**Goal:** 日報の走行距離を当日形式では今回、累計形式では差引から取り込む。

**Architecture:** OCRのボックス認識は変更せず、走行KM列の抽出だけを純粋関数へ分離する。右側の当日運賃との照合で段を選び、既存header.totalKmへ渡す。

**Tech Stack:** 既存JavaScript ES Modules、node:test、PP-OCRv5。追加依存なし。

## Task 1: 回帰テスト
- [x] `functions/src/header-distance.test.js`を追加。実写真の匿名化ボックスで`parseHeaderBoxes(photo1).totalKm === 253`、`parseHeaderBoxes(photo2).totalKm === 341`を検証する。
- [x] 印刷された253を使い254を計算しないこと、実車KMとの混同、隣の時間/金額、不明・負値・曖昧な段、従来の単一値を検証する。
- [x] 旧実装で14件中11件の失敗を確認。

## Task 2: 抽出の修正
- [x] `functions/src/header-distance.js`へ`readTotalKm(boxes, kmLabel)`を実装。値ボックスを列と行に対応させ、当日運賃と合う段だけ採用する。両段合致は距離が一致するときだけ採用し、不明な複数行はnullにする。
- [x] `functions/src/header-ocr.js`の走行KMの`valueBelow`呼出だけを新関数へ置き換える。日付/出庫/入庫は変更しない。
- [x] 関連19件pass。
- [x] 添付2枚を再OCRして253/341を確認。日付・出庫・帰庫は変更前と一致。

## Task 3: レビューとdev検証
- [x] 独立レビューで段の判定・既存互換性・画像のコミットなしを確認する。
- [x] Functions全117件中116件pass、外部画像がない既存統合テスト1件skip。diffと構文確認も成功。
- [ ] devのみへコミット・pushし、`firebase deploy --only functions:ocrReportFn --project taxi-dailydata-dev`で関数を更新する。
- [ ] 本番を変更せず、修正後の走行距離が入力欄に入る画面を提示し、検証結果と本番反映待ちをSESSION.mdへ記録する。

## 追加修正: 前回行の誤取込防止
- [x] ユーザーの確認依頼に対し、行名が全て欠損し前回453だけ残る場合に453を採用する問題を再現。
- [x] 行名の欠損・重複・逆転、前回運賃との一致、縦長の前回距離ボックス、64通りの欠損組合せを回帰テストに追加。修正前は関連26件中8件失敗。
- [x] 単一値フォールバックを廃止し、3行名の順序と値の最寄り行を必須にする。選択する段は今回/差引だけ。
- [x] 関連27件、Functions全体124件pass/既存1skip。添付2枚の再OCRは253/341を維持。独立レビューで指摘された中心がずれる縦長boxも4変形のテストを追加し、bbox全体の行境界判定で解消・承認。
- [ ] dev反映・正常起動確認の後、既承認機能の不備修正として本番へ反映・検証する。画面構成と正常な2枚の結果253/341は維持する。
