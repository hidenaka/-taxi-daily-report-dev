// TZ=Asia/Tokyo node .github/scripts/pax-history.mjs capture history
// node .github/scripts/pax-history.mjs csv history/*.jsonl > review.csv
// One JSONL event per observed revision. Store only public flight fields, never notice text.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {mergeSky,normalizeArrivals,dataDayOf,collectNoticePassengers,noticeNameToFlightNumber} from '../../tools/js/arrivals-data.js';
import {operatingNumber,passengerNotice} from '../../tools/js/arrivals-pax.js';

const pick=(obj,keys)=>Object.fromEntries(keys.split(' ').filter(k=>obj?.[k]!=null).map(k=>[k,obj[k]]));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const parse=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
const id=f=>[operatingNumber(f.flightNumber)?.replace(/^(.{2})0+(\d+)$/,'$1$2'),f.from].join('/');
const dayOf=t=>new Date(t+9*3600000).toISOString().slice(0,10);
function time(day,clock,scheduled) {
  if(!/^([012]\d):[0-5]\d$/.test(clock)) return NaN;
  let h=Number(clock.slice(0,2));
  if(h<6 && Number(scheduled?.slice(0,2))>=12) h+=24;
  return Date.parse(day+'T00:00:00+09:00')+(h*60+Number(clock.slice(3)))*60000;
}
function index(events){
  const rows=new Map();
  for(const event of events){
    for(const f of event.changes){
      if(!rows.has(f.id)) rows.set(f.id,{states:[],notices:[]});
      rows.get(f.id).states.push({f,event});
    }
    for(const n of event.notices) if(n.id) rows.get(n.id)?.notices.push(n);
  }
  return rows;
}

export function capture({data,sky,notice,now,revision,model},events=[]){
  const day=dataDayOf(data);
  if(!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(data.updatedAt))) throw Error('Invalid flight day');
  if(events.some(e=>e.day!==day)) throw Error('Mixed service days');
  const last=events.at(-1);
  if(last && (Date.parse(last.capturedAt)>=+now || Date.parse(last.feedAt)>Date.parse(data.updatedAt))) return null;
  const raw=structuredClone(data);
  delete raw.noticePassengers;
  mergeSky(raw,sky,now);
  const baseline=raw.flights.map(f=>pick(f,'seatCount loadFactor loadFactorSource estimatedPax estimatedTaxiPax status'));
  normalizeArrivals(raw,now);
  const rows=index(events),changes=[],notices=[];
  const seen=new Set();
  for(const [i,f] of raw.flights.entries()){
    if(f.previousService || !f.flightNumber || !f.from || f.paxSource==='notice') continue;
    const key=id(f);
    if(seen.has(key)) continue;
    seen.add(key);
    const state={id:key,operator:operatingNumber(f.flightNumber),baseline:baseline[i],
      ...pick(f,'flightNumber from fromName terminal poolLane wing isInternational scheduledTime estimatedTime actualTime overnightActual status aircraftCode seatCount paxSeatRange loadFactor loadFactorSource bookingScope paxSource estimatedPax estimatedTaxiPax taxiBaseRate taxiBoost taxiDelayBoost taxiLightningBoost lobbyExitTime source')};
    if(!same(rows.get(key)?.states.at(-1)?.f,state) || model!==last?.model) changes.push(state);
  }
  // Retain the last known roster for notices after midnight or during a SKY feed outage.
  const roster=new Map([...rows].map(([k,r])=>[k,r.states.at(-1).f]));
  for(const f of changes) roster.set(f.id,f);
  const nt=Date.parse(notice?.updatedAt);
  if(Number.isFinite(nt) && nt<=+now && dayOf(nt-5*3600000)===day){
    for(const nf of notice.lateFlights?.flights??[]){
      if(!Number.isInteger(nf.pax)||nf.pax<=0) continue;
      const number=noticeNameToFlightNumber(String(nf.name??'').normalize('NFKC'));
      const single={...notice,lateFlights:{flights:[nf]}};
      const matches=collectNoticePassengers({...data,flights:[...roster.values()]},single);
      const f=[...roster.values()].find(x=>Object.hasOwn(matches,x.flightNumber));
      const n={id:f?.id??null,number,updatedAt:notice.updatedAt,pax:nf.pax,
        approx:passengerNotice(nf,notice).paxApprox!==false,...pick(nf,'stall arrived'),eta:pick(nf.eta,'text approx')};
      if(!events.some(e=>e.notices.some(old=>same(old,n)))&&!notices.some(old=>same(old,n))) notices.push(n);
    }
  }
  const meta={schema:1,day,feedAt:data.updatedAt,overnightAt:data.overnightUpdatedAt??null,
    noticeAt:notice?.updatedAt??null,skyAt:sky?.updatedAt??null,model,
    weather:pick(data.weather,'weatherCode temperature precipitation cloudCover lightningActive lightningRecoveryStartHHMM'),
    listed:seen.size,skyIncluded:raw.flights.some(f=>f.sourceUpdatedAt)};
  if(last && !changes.length && !notices.length && Object.keys(meta).every(k=>same(meta[k],last[k]))) return null;
  return {...meta,capturedAt:now.toISOString(),revision,changes,notices};
}

// A notice is an observation, not an airline-confirmed count. Never select a prediction
// made after the first notice, landing, or cancellation. Keep flights without labels.
export function review(events){
  const out=[];
  for(const [key,{states,notices}] of index(events)){
    const {f,event}=states.at(-1),day=event.day;
    const sched=time(day,f.scheduledTime),actual=time(day,f.actualTime,f.scheduledTime);
    const ns=notices.slice().sort((a,b)=>Date.parse(a.updatedAt)-Date.parse(b.updatedAt));
    const ref=ns.filter(n=>!n.approx).at(-1)??ns.at(-1);
    const end=Math.min(Number.isFinite(actual)?actual:Infinity,ns.length?Date.parse(ns[0].updatedAt):Infinity,
      ...states.filter(s=>s.f.actualTime||['到着','欠航'].includes(s.f.status)).map(s=>Date.parse(s.event.capturedAt)));
    const eligible=states.filter(s=>Date.parse(s.event.capturedAt)<end && s.f.estimatedPax>0 && s.f.status!=='到着未確認');
    const first=eligible[0],latest=eligible.at(-1);
    const before=minutes=>eligible.filter(s=>Date.parse(s.event.capturedAt)<=sched-minutes*60000).at(-1)?.f.estimatedPax;
    const delay=Number.isFinite(actual-sched)?(actual-sched)/60000:null;
    const valid=!!(latest&&ref&&delay!==null&&f.status!=='欠航');
    const p=latest?.f;
    out.push({day,weekday:new Date(day+'T00:00Z').getUTCDay(),key,flightNumber:f.flightNumber,from:f.from,
      terminal:f.terminal,poolLane:f.poolLane,scheduled:f.scheduledTime,actual:f.actualTime,status:f.status,delayMinutes:delay,
      firstAt:first?.event.capturedAt,firstPax:first?.f.estimatedPax,
      pax60min:before(60),pax30min:before(30),latestAt:latest?.event.capturedAt,latestPax:p?.estimatedPax,baselinePax:p?.baseline.estimatedPax,
      eta:p?.estimatedTime,aircraft:p?.aircraftCode,seats:p?.seatCount,rate:p?.loadFactor,basis:p?.bookingScope??p?.paxSource??p?.loadFactorSource,
      model:latest?.event.model,noticeCount:ns.length,firstNotice:ns[0]?.updatedAt,firstNoticePax:ns[0]?.pax,noticeAt:ref?.updatedAt,
      noticePax:ref?.pax,approx:ref?.approx,deltaVsNotice:valid?p.estimatedPax-ref.pax:null,
      ...pick(latest?.event.weather,'weatherCode temperature precipitation cloudCover lightningActive')});
  }
  return out;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,...paths]=process.argv.slice(2);
  if(mode==='capture'){
    const read=name=>JSON.parse(fs.readFileSync('tools/data/'+name+'.json','utf8'));
    const data=read('arrivals'),day=dataDayOf(data);
    if(!day) throw Error('Missing day');
    fs.mkdirSync(paths[0],{recursive:true});
    const file=paths[0]+'/'+day+'.jsonl';
    const e=capture({data,sky:read('haneda-sky'),notice:read('pool-notice'),now:new Date(),
      revision:process.env.GITHUB_SHA,model:process.env.PAX_MODEL},parse(file));
    if(e){fs.appendFileSync(file,JSON.stringify(e)+'\n');console.log(day,e.listed,e.changes.length,e.notices.length);}
  }else if(mode==='csv'){
    const rows=paths.flatMap(file=>review(parse(file)));
    const cols=[...new Set(rows.flatMap(r=>Object.keys(r)))];
    const quote=v=>'"'+String(v??'').replace(/^[=+@]|^-(?!\d)/,"'$&").replaceAll('"','""')+'"';
    console.log(cols.join(','));
    for(const r of rows) console.log(cols.map(k=>quote(r[k])).join(','));
  }else throw Error('capture <directory> or csv <files...>');
}
