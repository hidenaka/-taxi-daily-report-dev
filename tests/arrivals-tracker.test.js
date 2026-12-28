import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchFlights,flightCard} from '../tools/js/flight-tracker.js';
import {normalizeArrivals,restorePassengerHistory,collectNoticePassengers} from '../tools/js/arrivals-data.js';
const day='2026-12-27';
const raw=()=>({updatedAt:day+'T23:45:00+09:00',flights:[
 {flightNumber:'NH4744',from:'CTS',fromName:'千歳',aircraftCode:'73D',scheduledTime:'23:30',actualTime:'02:37',overnightActual:true},
 {flightNumber:'JL530',from:'CTS',scheduledTime:'23:00',actualTime:'00:30'},
 {flightNumber:'JL530',from:'CTS',scheduledTime:'23:00',seatCount:369},
 {flightNumber:'NH082',from:'CTS',seatCount:525}]});
const change=(pax,paxApprox,ts)=>({day,name:'ADO44札幌',stall:4,pax,paxApprox,updatedAt:'2026-12-28T'+ts+':00+09:00'});
const early=change(80,true,'00:40'),late=change(108,false,'01:36');
test('追跡は会社名・ゼロ・全角・共同運航を正規化し、前日便を除く',()=>{
 const {flights}=normalizeArrivals(raw());
 for(const q of ['ＡＮＡ８２','ANA 82便','NH082','82']) assert.deepEqual(matchFlights(flights,q),[flights[3]]);
 for(const q of ['ADO44','NH4744','HD44']) assert.deepEqual(matchFlights(flights,q),[flights[0]]);
 assert.deepEqual(matchFlights(flights,'JAL530'),[flights[2]]);
 for(const q of ['ANA','123456789','<img>','']) assert.deepEqual(matchFlights(flights,q),[]);
});
test('掲示後の再読込で変更時刻と事前推計を復元し、到着実績を保つ',()=>{
 const data=normalizeArrivals(raw());
 const board={flightPaxHistory:[late,early,late,change(100,true,'02:10')]};
 restorePassengerHistory(data,board);restorePassengerHistory(data,board);
 const f=data.flights[0];
 assert.deepEqual(f.paxHistory.map(h=>h.pax),[80,108]);
 assert.equal(f.beforeNoticePax,122);
 assert.equal(f.status,'到着');
 assert.equal(f.noticePending,undefined);
 assert.match(flightCard(f),/00:40.*約80人.*01:36.*108人/);
 assert.match(flightCard(f),/-14人/);
});
test('別日の同一便・誤った出発地・欠航には掲示履歴を混ぜない',()=>{
 const board={flightPaxHistory:[{...early,day:'2026-12-26'},{...late,updatedAt:'2026-12-28T05:00:00+09:00'}]};
 assert.deepEqual(collectNoticePassengers(raw(),board),{});
 for(const props of [{from:'AKJ'},{status:'欠航'}]){
   const data=raw();Object.assign(data.flights[0],props);
   assert.deepEqual(collectNoticePassengers(data,{flightPaxHistory:[late]}),{});
 }
});
test('更新のない掲示を繰り返し保存しても初回取得時刻が残る',()=>{
 const data=raw();
 const log=collectNoticePassengers(data,{flightPaxHistory:[early,late]});
 const latest=collectNoticePassengers(data,{flightPaxHistory:[early,late,change(108,false,'02:50')]},log);
 assert.deepEqual(latest,log);
});
test('前回の人数は参考欄だけに表示。履歴のまとめでは当日の掲示の号を優先',()=>{
 const d=raw();d.updatedAt='2026-12-28T12:30:00+09:00';
 const board={flightPaxHistory:[late]};
 normalizeArrivals(d);restorePassengerHistory(d,board);
 assert.match(flightCard(d.flights[0]),/前回の掲示.*108人/);
 assert.equal(d.flights[0].estimatedPax,122);
 const yesterday=normalizeArrivals(raw());
 yesterday.summary={maxDelayFlight:{flightNumber:'NH4744',poolLane:3},overnightFlights:[{flightNumber:'NH4744',poolLane:3}]};
 restorePassengerHistory(yesterday,board);
 assert.equal(yesterday.summary.maxDelayFlight.poolLane,4);
 assert.equal(yesterday.summary.overnightFlights[0].poolLane,4);
 assert.equal(yesterday.flights[0].poolLane,4);
});
