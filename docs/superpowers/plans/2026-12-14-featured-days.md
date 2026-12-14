# Featured Days Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 分析→振り返りで4種類の特徴的な日をランキングし、当日の日報を開けるようにする。

**Architecture:** 集計を純粋関数、表示をHTML生成関数へ分ける。既存の個人データ・車種・期間の絞り込みを使い、新しいデータ保存やAPIは追加しない。

**Tech Stack:** HTML、既存CSS、JavaScript ES Modules、node:test。追加依存なし。

## Task 1: 集計と地域判定（実装担当エージェント）
Files: `js/featured-days.js`, `tests/featured-days.test.js`, `js/data/featured-city-names.js`（親が公式XLSXから生成）。

- [x] `classifyFeaturedPlace` と `buildFeaturedDayRankings` の失敗するテストを先に作り実行する。単価は合計売上や平均額ではなく最高の1乗車であることを固定する。

```js
const d = {date:'2026-12-12', departureTime:'07:00', returnTime:'02:20',
  trips:[{amount:29800,boardTime:'23:00',alightTime:'00:30',boardPlace:'新宿区新宿',alightPlace:'千葉県成田市'},
         {amount:70000,isCancel:true}]};
const r = buildFeaturedDayRankings([d]);
assert.equal(r.fare[0].value, 29800);
assert.equal(r.long[0].value, 90);
assert.equal(r.short[0].value, 1160);
assert.equal(r.outside[0].value, 1);
```

- [x] 設計書のAPI契約どおり実装する。住所の都道府県・市名優先、23区と2市、未知住所を区別する。欠損時刻を0と補完しない。
- [x] 住所不明、0回判定可能、不明で0回を断定できない、キャンセル、合計だけ、日またぎ、同点、重複日付、入力非変更のテストを通す。
- [x] `node --test tests/featured-days.test.js` を実行し、指摘事項と赤→緑の結果を報告する。

## Task 2: 安全な表示と既存画面への接続（親エージェント）
Files: `js/featured-days-view.js`, `tests/featured-days-view.test.js`, `review.html`, `sw.js`.

- [x] 表示の失敗するテストを先に作成。運賃、翌日表記、日報リンク、不明住所、空データ、住所のHTMLエスケープを固定する。

```js
const html = renderFeaturedDayRanking({fare:[{
  date:'2026-12-12',value:29800,boardPlace:'<img src=x>',alightPlace:'成田市'
}],summary:{days:1}}, 'fare');
assert.match(html, /detail\.html\?date=2026-12-12/);
assert.match(html, /29,800/);
assert.ok(!html.includes('<img src=x>'));
```

- [x] 表示関数を実装し、`review.html` の分析期間直下に4つの切替と表示本文を追加する。
- [x] `renderAll()` で `buildFeaturedDayRankings(allDrives)` を呼ぶ。指標の切替は集計済みモデルを使い、`aria-pressed` を更新する。
- [x] Service Workerを最新の版数+1へ更新し、両モジュールを `STATIC_FILES` へ登録する。
- [x] 関連テスト、構文確認、Service Workerの静的import検査を通す。

## Task 3: レビュー、開発配信、画面確認
Files: 上記のファイル、設計・計画書、ルート `SESSION.md`.

- [x] fresh reviewerで仕様準拠を確認した後、別のレビューでコード品質を確認する。指摘を直して再検証する。
- [x] `npm test > /private/tmp/cabis-featured-final.log 2>&1` と `git diff --check` を実行する。
- [x] 実際のページで4種の切替、期間・車種変更、当日の日報リンク、空データを確認する。検証用データを実アカウントに保存しない。
- [ ] dev/mainへ反映し、配信成功を確認。390pxの実装画面のスクショを保存してユーザーへ提示する。
- [ ] 引継ぎを更新。本番タグの反映はユーザーの画面確認後に行う。

## 検証済みの結果
- 集計32件、表示10件、既存を含む関連106件、全体1386件が成功。
- 仕様レビュー・品質レビューとも指摘解消済み。
- 実ブラウザーで3/6/12月度、車種、4指標、日報URLを確認。320px/390pxで横はみ出しなし、切替ボタン44px以上。
- 配信後の状態と本番確認待ちはプロジェクトルートのSESSION.mdへ記録する。

## 2026-12-15 時間の意味の訂正
- [x] ユーザーの訂正: 長い方は1回の実車時間、短い方は1日の営業時間。表示名と集計を分離する。
- [x] 回帰テストを先に作り、旧実装で13件失敗することを確認。
- [x] 各日の最長1乗車を乗降時刻で計算し、出庫〜帰庫の短い順は維持する。日またぎ、キャンセル、合計のみ、時刻不明を扱う。
- [x] 乗降時刻・場所と日報リンクの表示へ変更。関連47件が成功。
- [x] 全体1391件成功、独立レビュー承認。390px/320pxで横はみ出しなし・ボタン44px以上。期間/車種切替、乗降時刻、日報URLを確認。
- [ ] devへ反映してスクショ提示。本番タグは画面確認後。
- [x] dev実画面で、新しいSWでもHTTPキャッシュの旧モジュールを取り込む問題を再現。インストール時の同一オリジン静的ファイルを `cache: 'reload'` で取得し、v486へ更新。回帰テストを追加。
