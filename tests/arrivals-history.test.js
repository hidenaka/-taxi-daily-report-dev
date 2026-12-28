import test from 'node:test';
import assert from 'node:assert/strict';
import {capture,review} from '../.github/scripts/pax-history.mjs';
const at=(s)=>'2026-12-'+(s<'05:00'?'28':'27')+'T'+s+':00+09:00';
const f={flightNumber:'NH4744',from:'CTS',terminal:'T2',poolLane:4,aircraftCode:'73D',scheduledTime:'23:00',status:'不明',estimatedPax:95};
function append(events,t,extra={},pax,approx=true){
  const now=new Date(at(t));
  const notice={updatedAt:at(t),liveText:'DO NOT ARCHIVE',lateFlights:{flights:[{name:'ADO44札幌',pax,paxApprox:approx}]}};
  const data={updatedAt:at('20:00'),weather:{precipitation:3},flights:[{...f,...extra}]};
  const e=capture({now,data,notice,model:'test'},events);
  if(e) events.push(e);
  return e;
}
test('初回・変更・深夜の掲示訂正を残し、掲示後の推定を検証に混入させない',()=>{
  const events=[];
  append(events,'20:00');
  append(events,'22:10',{aircraftCode:'763'});
  append(events,'22:50',{estimatedTime:'24:20'},80);
  append(events,'00:20',{actualTime:'00:19',overnightActual:true},108,false);
  append(events,'00:30',{actualTime:'00:19',overnightActual:true},120);
  const [r]=review(JSON.parse(JSON.stringify(events)));
  assert.deepEqual([r.firstPax,r.pax60min,r.pax30min,r.latestPax],[122,122,244,244]);
  assert.deepEqual([r.firstNoticePax,r.noticeCount,r.noticePax,r.deltaVsNotice,r.delayMinutes],[80,3,108,136,79]);
  assert.equal(r.precipitation,3);
  assert.ok(!JSON.stringify(events).includes('DO NOT ARCHIVE'));
});
test('定刻便の掲示なし、着陸後に初取得、欠航を誤差ゼロとして数えない',()=>{
  for(const extra of [{actualTime:'23:00'},{status:'欠航'}]){
    const events=[];
    append(events,'20:00');
    append(events,'23:05',extra);
    const [r]=review(events);
    assert.equal(r.deltaVsNotice,null);
    assert.equal(r.noticeCount,0);
  }
  const events=[];
  append(events,'23:10',{actualTime:'23:00'},100,false);
  assert.equal(review(events)[0].firstPax,undefined);
});
test('重複と古い再実行を無視し、出発地不一致は未照合で残す',()=>{
  const events=[];
  append(events,'21:00',{from:'AKJ'},100);
  assert.equal(events[0].notices[0].id,null);
  assert.equal(append(events,'20:00'),null);
  const e=capture({now:new Date(at('21:01')),data:{updatedAt:at('20:00'),weather:{precipitation:3},flights:[{...f,from:'AKJ'}]},notice:{updatedAt:at('21:00')},model:'test'},events);
  assert.equal(e,null);
});
