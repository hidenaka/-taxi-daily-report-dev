import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcIncentive, resolvePremiumIncentive } from '../js/payroll.js';

const day = (date, exclTax) => ({ date, vehicleType: 'premium', trips: [{ amount: Math.round(exclTax * 1.1), isCancel: false }] });

test('8万円・history なしの古い設定は 2026-08-16 以降 8.5万円で判定する', () => {
  const config = { premiumIncentive: { thresholdSalesExclTax: 80000, amountPerShift: 2000 } };
  assert.equal(calcIncentive([day('2026-12-01', 82000)], config), 0);
  assert.equal(calcIncentive([day('2026-12-01', 86000)], config), 2000);
  // 切り替え前の日は当時の8万円のまま
  assert.equal(calcIncentive([day('2026-08-10', 82000)], config), 2000);
});

test('会社が独自に決めた基準(8万円以外)はそのまま使う', () => {
  const pi = { thresholdSalesExclTax: 70000, amountPerShift: 3000 };
  assert.equal(resolvePremiumIncentive(pi, '2026-12-01').thresholdSalesExclTax, 70000);
});
