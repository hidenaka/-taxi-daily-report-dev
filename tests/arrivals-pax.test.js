import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLiveNotices, collectNoticePassengers, normalizeArrivals } from '../tools/js/arrivals-data.js';
import { renderPassengerLine } from '../tools/js/arrivals-render.js';

const flight = (flightNumber, extra={}) => ({
  flightNumber, from:'CTS', seatCount:200, estimatedPax:150, loadFactor:0.75, loadFactorSource:'route',
  scheduledTime:'23:30', isInternational:false, ...extra
});
const data = (flights,day='2026-12-27') => ({updatedAt:day+'T23:45:00+09:00',flights});
const at = new Date('2026-12-28T01:37:00+09:00');
function notice(approx=false) {
  return {updatedAt:'2026-12-28T01:36:10+09:00',
    liveText:approx?'ADO44札幌 1時55分 約80人':'ADO44札幌 2時38分 108人',
    lateFlights:{flights:[{name:'ADO44札幌',eta:{text:approx?'1:55':'2:38',approx:true},pax:approx?80:108,stall:4}]}};
}
test('国内と国際、ANA期間平均とJAL日別の区別、欠航と他社コードシェアは除外',()=>{
  const fs=['NH082','JL530','NH111','JL006','NH3872','NH2472','JL010'].map((n,i)=>
    flight(n,{isInternational:i===2||i===3,status:i===6?'欠航':'不明'}));
  normalizeArrivals(data(fs,'2026-12-28'),at);
  assert.deepEqual(fs.map(f=>f.estimatedPax),[153,133,164,146,167,167,150]);
  assert.match(renderPassengerLine(fs[0]),/ANA 国内・期間平均 予約率 76.7%/);
  assert.match(renderPassengerLine(fs[1]),/JAL 国内上り・日別 予約率 66.6%/);
  assert.doesNotMatch(renderPassengerLine(fs[6]),/150|予約率/);
});
test('公表期間の前後は路線月別推定に戻り、翌日到着でも運航日の率を使用',()=>{
  for(const [day,n] of [['2026-12-24',167],['2026-12-25',118],['2027-01-03',161],['2027-01-04',161]]){
    const f=flight('JL530',{actualTime:'01:30',overnightActual:true});
    normalizeArrivals(data([f],day),at);
    assert.equal(f.estimatedPax,n);
  }
});
test('AIRDO 73Dの定員と予約率 → 掲示概算 → 掲示人数、約は時刻と分ける',()=>{
  const f=flight('NH4744',{aircraftCode:'73D',taxiBaseRate:0.075,taxiBoost:3,taxiDelayBoost:2});
  const a=normalizeArrivals(data([f]),at);
  assert.deepEqual([f.seatCount,f.estimatedPax,f.estimatedTaxiPax],[144,122,49]);
  applyLiveNotices(a.flights,notice(true),at);
  assert.match(renderPassengerLine(f),/現地掲示 約80人/);
  applyLiveNotices(a.flights,notice(),at);
  assert.equal(a.flights.length,1);
  assert.deepEqual([f.estimatedPax,f.poolLane,f.estimatedTaxiPax],[108,4,43]);
  assert.match(renderPassengerLine(f),/現地掲示 108人.*参考 75.0%/);
  assert.equal(f.actualTime,undefined);
});
test('翌日や出発地不一致の掲示は使わず、同じ便を重複生成しない',()=>{
  const fs=[flight('NH4744',{from:'AKJ'})];
  assert.equal(applyLiveNotices(fs,notice(),at,'2026-12-28'),false);
  applyLiveNotices(fs,notice(),at,'2026-12-27');
  assert.equal(fs.length,1);
  assert.equal(fs[0].estimatedPax,150);
});
test('履歴には人数だけを保存。概算で確度を落とさず、到着済み便の時刻は維持',()=>{
  const f=flight('NH4744',{aircraftCode:'73D',actualTime:'02:37',overnightActual:true});
  const a=data([f]);
  const saved=collectNoticePassengers(a,notice());
  a.noticePassengers=collectNoticePassengers(a,notice(true),saved);
  normalizeArrivals(a,at);
  assert.equal(f.poolLane,4);
  assert.deepEqual([f.estimatedPax,f.actualTime,f.status,f.noticePending],[108,'02:37','到着',undefined]);
  assert.deepEqual(collectNoticePassengers(data([f],'2026-12-28'),notice()),{});
});
test('複数行掲示、便名ゼロ、具体的な人数と概算を別々に認識',()=>{
  const fs=[flight('NH084'),flight('JL530')];
  const n=notice();
  n.liveText='ANA84札幌\n降機客数約150人\nJAL530札幌 15時頃 150人';
  n.lateFlights.flights=fs.map((_,i)=>({name:i?'JAL530札幌':'ANA84札幌',pax:150}));
  applyLiveNotices(fs,n,at);
  assert.deepEqual(fs.map(f=>f.paxApprox),[true,false]);
});

test('国内仕様と国際仕様を分離し、再適用しても人数が変わらない',()=>{
  const fs = [flight('NH082',{aircraftCode:'78K'}), flight('JL530',{aircraftCode:'788'}),
    flight('NH4744',{aircraftCode:'763'}), flight('JL006',{aircraftCode:'351',isInternational:true})];
  for(let i=0;i<2;i++){
    normalizeArrivals(data(fs,'2026-12-24'),at);
    assert.deepEqual(fs.map(f=>f.seatCount),[429,291,288,239]);
    assert.deepEqual(fs.map(f=>f.estimatedPax),[358,243,240,179]);
  }
});
