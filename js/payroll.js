import { DEFAULT_CONFIG } from './default-config.js';
const TAX_RATE = 1.1;

// その乗務の売上が「概算」か。
// 日報の写真が読めなかったときの「合計のみ」入力は、明細が無く総額を手で入れる。
// 金額そのものは実績だが明細に基づかないので、集計表示ではそれと分かるようにする。
//
// _summaryOnly が無くても「明細ゼロ＋総額あり」なら概算として扱う。過去に一度入って
// revert された「合計のみ」モードの記録やフラグが落ちた記録を、売上0として取りこぼさない
// ため（0扱いだと合計から消えるのに出番数だけ増え、1乗務平均が下がる）。
export function isApproxSales(drive) {
  if (!drive) return false;
  if (drive._summaryOnly === true) return true;
  const hasTrips = Array.isArray(drive.trips) && drive.trips.length > 0;
  return !hasTrips && (Number(drive.totalSales) || 0) > 0;
}

// 1件の乗車が売上に計上する金額。
// キャンセルは原則0だが、タクシーチケット等で営業収益が補填される場合があり、
// その分は明細の金額欄に手入力される。入っていれば実収入なので計上する
// (2026-08-10 本人要望。金額0のキャンセル=従来どおり売上ゼロで挙動不変)。
// 営業回数・実車距離は「実際に走った」量なのでキャンセルを数えない — 呼び出し側は
// 従来どおり isCancel で除外してよい。ここで扱うのは金額だけ。
export function tripAmount(trip) {
  if (!trip) return 0;
  const amt = Number(trip.amount) || 0;
  if (amt <= 0) return 0;
  return amt; // キャンセルでも金額が入っていれば計上(補填分)
}

// キャンセルなのに金額が入っている=補填ありの乗車か。表示側のバッジ判定に使う。
export function isCompensatedCancel(trip) {
  return Boolean(trip && trip.isCancel && (Number(trip.amount) || 0) > 0);
}

export function calcDailySales(drive) {
  // 合計のみ日報（OCR失敗時のフォールバック入力）: 明細が無いので totalSales をそのまま売上とする。
  const inclTax = isApproxSales(drive)
    ? (Number(drive.totalSales) || 0)
    : (drive.trips || [])
        .reduce((sum, t) => sum + tripAmount(t), 0);
  return {
    inclTax,
    exclTax: inclTax / TAX_RATE
  };
}

// 歩率の段を決める売上の対象になる出番数の上限。
// 12乗務目以降(公出)は固定歩率で、段の判定には関わらない。
// calcTotalPay の 12乗務以上の分岐が drives.slice(0, 11) で歩率を出しているのと同じ規則。
export const RATE_TIER_SHIFT_CAP = 11;

// 段の判定に使う出番だけを取り出す(日付昇順前提。1〜11出番目)。
export function tierBasisDrives(drives) {
  const arr = Array.isArray(drives) ? drives : [];
  return arr.slice(0, RATE_TIER_SHIFT_CAP);
}

// 段の判定に使う売上(税抜)。ホームの歩率マップ・次の段の条件はこれを基準にする。
// 月度合計(全出番)を使うと、12出番目以降の売上まで段に効いてしまう(2026-09-11 本人指摘)。
export function tierBasisSalesExcl(drives) {
  return calcMonthlySales(tierBasisDrives(drives)).exclTax;
}

export function calcMonthlySales(drives) {
  let inclTax = 0;
  for (const drive of drives) {
    inclTax += calcDailySales(drive).inclTax;
  }
  return {
    inclTax,
    exclTax: inclTax / TAX_RATE,
    shiftCount: drives.length
  };
}

export function findRate(tiers, salesExclTax) {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    console.warn('findRate: tiers is not a valid array, using fallback rate 0.6');
    return 0.6;
  }
  for (const tier of tiers) {
    if (salesExclTax >= tier.salesMin && salesExclTax < tier.salesMax) {
      return tier.rate;
    }
  }
  // 範囲外（最大超）→最大ティアの率
  return tiers[tiers.length - 1].rate;
}

// 現在の累計(税抜)が属するティアの index を返す。範囲外（最大超）→末尾
export function findTierIdx(tiers, salesExclTax) {
  if (!Array.isArray(tiers) || tiers.length === 0) return -1;
  for (let i = 0; i < tiers.length; i++) {
    if (salesExclTax >= tiers[i].salesMin && salesExclTax < tiers[i].salesMax) return i;
  }
  return tiers.length - 1;
}

// 現ティアより rate が高い直近の上位ティア（売上を増やす方向に進んで最初に出会う高 rate ティア）
export function findNextHigherRateTier(tiers, currentIdx) {
  if (!Array.isArray(tiers) || currentIdx < 0 || currentIdx >= tiers.length) return null;
  const currentRate = tiers[currentIdx].rate;
  for (let i = currentIdx + 1; i < tiers.length; i++) {
    if (tiers[i].rate > currentRate) return { tier: tiers[i], idx: i };
  }
  return null;
}

// 現ティアより rate が低い直近の上位ティア（売上を増やす方向に進んで最初に出会う低 rate ティア = 越えると歩率が下がる境界）
export function findNextLowerRateTier(tiers, currentIdx) {
  if (!Array.isArray(tiers) || currentIdx < 0 || currentIdx >= tiers.length) return null;
  const currentRate = tiers[currentIdx].rate;
  for (let i = currentIdx + 1; i < tiers.length; i++) {
    if (tiers[i].rate < currentRate) return { tier: tiers[i], idx: i };
  }
  return null;
}

function getRateTable(config) {
  if (!config || typeof config !== 'object') return null;
  if (config.rateTable && typeof config.rateTable === 'object') return config.rateTable;
  return null;
}

export function calcBasePay(drives, config, options = {}) {
  const shiftCount = drives.length;
  // 有給を取った日は乗務しないので、その分だけ責任出番(＝歩率テーブルの段)が下がる。
  // 例: 責任11出番で1日有給 → 10出番のテーブルで計算する
  // (2026-08-14 本人指摘。従来は config.responsibilityShifts をそのまま使い、
  //  10出番+有給1日でも11出番のテーブルが選ばれていた)。
  // options.paidLeaveDays は calcTotalPay が期間内の有給日数を渡す。
  // options.respShifts があればそれが実効責任出番(呼び出し側が予定表から算出済み)。
  // 無ければ設定値から期間内の有給日数を引く。
  const paidLeaveDays = Math.max(0, Number(options.paidLeaveDays) || 0);
  const respShifts = (Number.isFinite(options.respShifts) && options.respShifts > 0)
    ? Math.max(1, Math.floor(options.respShifts))
    : Math.max(1, (config.responsibilityShifts || 11) - paidLeaveDays);

  // 固定歩率モード
  if (config.payrollMode === 'fixed_rate') {
    const monthly = calcMonthlySales(drives);
    const rate = config.fixedRate || 0.55;
    return {
      basePay: monthly.exclTax * rate,
      rate,
      shiftCount,
      extraRate: null,
      breakdown: {
        mode: 'fixed_rate',
        salesExclTax: monthly.exclTax,
        rate,
        basePay: monthly.exclTax * rate
      }
    };
  }

  // 変動歩率モード(既存)
  const rateTable = getRateTable(config);

  if (!rateTable) {
    console.warn('calcBasePay: rateTable missing, using fallback');
    const monthly = calcMonthlySales(drives);
    return {
      basePay: monthly.exclTax * 0.6,
      rate: 0.6,
      shiftCount,
      breakdown: {
        mode: 'fallback',
        salesExclTax: monthly.exclTax,
        rate: 0.6,
        basePay: monthly.exclTax * 0.6
      }
    };
  }

  if (shiftCount <= 11) {
    const monthly = calcMonthlySales(drives);
    // useResponsibilityTier: 予定責任出番(respShifts)ベースでティア表を選ぶ
    // 例: shiftCount=10, respShifts=11 → rateTable["11"]を使う(途中段階の暫定計算用)
    // デフォルト false → 実shiftCountベース(過去月の実績計算用、互換性維持)
    // 予定ベースで選ぶ場合も、既に実出番が予定を超えていればそちらを採る(過小評価を防ぐ)。
    const tierKey = options.useResponsibilityTier
      ? String(Math.min(Math.max(respShifts, shiftCount), 11))
      : String(shiftCount);
    const tiers = rateTable[tierKey] || rateTable["11"];
    const rate = findRate(tiers, monthly.exclTax);
    const basePay = monthly.exclTax * rate;
    return {
      basePay,
      rate,
      shiftCount,
      breakdown: {
        mode: 'tiered_11_or_less',
        tierKey,
        salesExclTax: monthly.exclTax,
        rate,
        basePay,
        extras: []
      }
    };
  }

  // 12乗務以上: 11乗務目までで歩率算出 + 12乗務目以降は固定率
  const drives11 = drives.slice(0, 11);
  const monthly11 = calcMonthlySales(drives11);
  const rate11 = findRate(rateTable["11"], monthly11.exclTax);
  const basePay11 = monthly11.exclTax * rate11;
  let basePay = basePay11;

  const extraRate = rateTable["12_13rate"] || 0.62;
  const extras = [];
  for (let i = 11; i < drives.length; i++) {
    const drive = drives[i];
    const daily = calcDailySales(drive);
    const addPay = daily.exclTax * extraRate;
    basePay += addPay;
    extras.push({
      shiftNo: i + 1,
      date: drive.date,
      salesExclTax: daily.exclTax,
      rate: extraRate,
      addPay
    });
  }

  return {
    basePay,
    rate: rate11,
    shiftCount,
    extraRate,
    breakdown: {
      mode: 'tiered_12_or_more',
      tierKey: '11',
      salesExclTax11: monthly11.exclTax,
      rate11,
      basePay11,
      extras,
      extraTotal: basePay - basePay11,
      basePay
    }
  };
}

// その日に適用されるインセンティブ基準を返す。history に until 以前のものがあれば
// 当時の基準を使う(基準額が変わっても過去の給与が変わらないようにするため)。
// 8.5万円へ切り替える前に保存された設定(税抜8万円・2,000円・history なし)は、
// 会社・個人とも今の既定(2026-08-16 から8.5万円、それより前は8万円)に読み替える。
export function upgradeLegacyPremiumIncentive(premiumIncentive) {
  const pi = premiumIncentive;
  if (pi && !(Array.isArray(pi.history) && pi.history.length)
    && Number(pi.thresholdSalesExclTax) === 80000 && Number(pi.amountPerShift) === 2000) {
    return DEFAULT_CONFIG.premiumIncentive;
  }
  return pi;
}

export function resolvePremiumIncentive(premiumIncentive, date) {
  const cur = upgradeLegacyPremiumIncentive(premiumIncentive) || {};
  const past = Array.isArray(cur.history) ? [...cur.history].sort((a, b) => String(a.until).localeCompare(String(b.until))) : [];
  if (date) {
    for (const h of past) {
      if (h && h.until && date <= h.until) return h;
    }
  }
  return cur;
}

export function calcIncentive(drives, config) {
  let total = 0;
  for (const drive of drives) {
    if (drive.vehicleType !== 'premium') continue;
    const { thresholdSalesExclTax, amountPerShift } = resolvePremiumIncentive(config.premiumIncentive, drive.date);
    const daily = calcDailySales(drive);
    if (daily.exclTax > thresholdSalesExclTax) total += amountPerShift;
  }
  return total;
}

export function calcPaidLeavePay(config, periodStart, periodEnd) {
  const dates = config?.shifts?.paidLeaveDates || [];
  const inPeriod = dates.filter(d => d >= periodStart && d <= periodEnd);
  return {
    days: inPeriod.length,
    amount: inPeriod.length * (config.paidLeaveAmount || 0),
    dates: inPeriod
  };
}

export function calcTotalPay(drives, config, periodStart, periodEnd, options = {}) {
  const paidLeave = (periodStart && periodEnd)
    ? calcPaidLeavePay(config, periodStart, periodEnd)
    : { days: 0, amount: 0, dates: [] };
  // 有給日数を歩率テーブルの段選びへ伝える(呼び出し側の明示指定があればそちらを優先)。
  const base = calcBasePay(drives, config, {
    ...options,
    paidLeaveDays: options.paidLeaveDays ?? paidLeave.days,
  });
  const incentive = calcIncentive(drives, config);
  return {
    ...base,
    incentive,
    paidLeaveDays: paidLeave.days,
    paidLeaveAmount: paidLeave.amount,
    total: base.basePay + incentive + paidLeave.amount
  };
}

// 残りの乗務すべてで一律 X 円(税込)稼いだとき、月度目標がちょうど達成される
// X を二分探索で求める。割り戻し(一律歩率で除算)ではなく実際の給与計算
// calcTotalPay を使うため、段階歩率(1〜11乗務目)・12乗務目以降の固定率
// (rateTable["12_13rate"])・プレミアムインセンティブを正しく反映する。
//
//   actualDrives   : 入力済みの実乗務(配列)
//   remainingShifts: 残り乗務の車種リスト [{ vehicleType }]
//   target         : 目標額(手取り or 総支給。targetType で切替)
//   takeHomeRate   : 手取り率(総支給→手取り)
//   targetType     : 'takehome'(既定) or 'gross'。'gross' のとき total を直接 target と比較
// 戻り値: 1乗務あたり必要売上(税込)。達成済み・残り乗務0なら 0。
export function requiredUniformSales(actualDrives, remainingShifts, config, periodStart, periodEnd, target, takeHomeRate, targetType = 'takehome') {
  if (!Array.isArray(remainingShifts) || remainingShifts.length === 0) return 0;
  if (!(takeHomeRate > 0)) return 0;

  const compareValue = (inclTaxPerShift) => {
    const sim = remainingShifts.map((s, i) => ({
      trips: [{ amount: inclTaxPerShift, isCancel: false }],
      vehicleType: (s && s.vehicleType) ? s.vehicleType : 'japantaxi',
      date: '_req_' + i
    }));
    const drives = [...(actualDrives || []), ...sim];
    const total = calcTotalPay(drives, config, periodStart, periodEnd).total;
    return targetType === 'gross' ? total : total * takeHomeRate;
  };

  // 既に達成済み
  if (compareValue(0) >= target) return 0;

  // 目標到達まで上限を拡張
  let hi = 100000;
  let guard = 0;
  while (compareValue(hi) < target && guard++ < 40) hi *= 2;

  // 二分探索(税込・1円未満精度まで)
  let lo = 0;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (compareValue(mid) < target) lo = mid; else hi = mid;
  }
  return hi;
}

// 残り出番を「これまでの1出番平均(税込)」で補完し、責任出番(段階歩率)＋
// 公出(12出番目以降・固定率)を含めた月度着地を calcTotalPay で求める。
// targetShifts = 予定出番数(plannedShifts)。残出番の車種は現状のプレミアム比率を踏襲。
export function predictMonthly(drives, config, periodStart, periodEnd, targetShifts) {
  const monthly = calcMonthlySales(drives);
  const avgDailyInclTax = monthly.inclTax / drives.length;
  const target = targetShifts ?? config.responsibilityShifts;
  const remaining = target - drives.length;
  if (remaining <= 0) return calcTotalPay(drives, config, periodStart, periodEnd);
  const premiumCount = drives.filter(d => d.vehicleType === 'premium').length;
  const premiumRemaining = Math.round(remaining * (premiumCount / drives.length));
  const simulated = [...drives];
  for (let i = 0; i < remaining; i++) {
    const vt = i < premiumRemaining ? 'premium' : 'japantaxi';
    simulated.push({ trips: [{ amount: avgDailyInclTax, isCancel: false }], vehicleType: vt, date: '_p_' + i });
  }
  return calcTotalPay(simulated, config, periodStart, periodEnd);
}

// 残りの乗務を一律 avgInclPerShift 円(税込)で走ったと仮定した月度の給与。
// 歩率判定のシミュレーション用。段階歩率・公出・インセンティブは calcTotalPay の正式計算に任せる。
//   remainingShifts: 残り乗務の車種リスト [{ vehicleType }]
export function simulateMonthlyWithAvg(actualDrives, remainingShifts, config, periodStart, periodEnd, avgInclPerShift) {
  return simulateMonthlySplit(actualDrives, remainingShifts, config, periodStart, periodEnd, avgInclPerShift, avgInclPerShift);
}

// 残りの乗務のうち、11出番目までを avgTo11、12出番目以降を avgAfter11 (どちらも税込)で走ったと仮定した月度の給与。
// 11出番目までは歩率の段を決め、12出番目以降は固定率で足される(calcBasePay の規則)ので、別々に試せるようにする。
export function simulateMonthlySplit(actualDrives, remainingShifts, config, periodStart, periodEnd, avgTo11, avgAfter11) {
  const done = (actualDrives || []).length;
  const sim = (Array.isArray(remainingShifts) ? remainingShifts : []).map((s, i) => ({
    trips: [{ amount: Math.max(0, Number(done + i < 11 ? avgTo11 : avgAfter11) || 0), isCancel: false }],
    vehicleType: (s && s.vehicleType) ? s.vehicleType : 'japantaxi',
    date: '_sim_' + i
  }));
  return calcTotalPay([...(actualDrives || []), ...sim], config, periodStart, periodEnd);
}
