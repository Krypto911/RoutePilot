/*
The contents of this file are subject to the Common Public Attribution License Version
1.0 (the “License”); you may not use this file except in compliance with the License.
You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
been added to cover use of software over a computer network and provide for limited
attribution for the Original Developer. In addition, Exhibit A has been modified to be
consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
WARRANTY OF ANY KIND, either express or implied. See the License for the specific
language governing rights and limitations under the License.
The Original Code is RoutePilot.
The Initial Developer of the Original Code is Krypto911. All portions of the code
written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
*/
// Independent behavioral checks. Deliberately outside agent-editable app/tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stage=Number(process.argv[2]?.slice(3));
// Isolated feature acceptance still checks the completed foundation. RP11/12 stay cumulative.
const taskOnly=process.argv.includes('--task-only');
const includesStage=n=>stage>=n&&(!taskOnly||n<=2||stage===n||stage>=11);
let count=0;
function check(value,message){count++;assert.ok(value,message);}
function eq(a,b,message){count++;assert.deepEqual(a,b,message);}
function rejects(fn,message){count++;assert.throws(fn,message);}
function read(p){return fs.readFileSync(path.join(root,p),'utf8');}
function memory(){const data=new Map();return {get length(){return data.size;},key(i){return [...data.keys()][i]??null;},getItem(k){return data.get(k)??null;},setItem(k,v){data.set(k,String(v));},removeItem(k){data.delete(k);}};}
try {
 const html=read('app/index.html'), css=read('app/styles.css');
 const ui=fs.readdirSync(path.join(root,'app')).filter(f=>/\.(?:mjs|js)$/.test(f)).sort().map(f=>read('app/'+f)).join('\n');
 const all=html+'\n'+css+'\n'+ui;
 check(/viewport/.test(html),'mobile viewport');
 for(const name of ['Dashboard','Trip','Nearby Stops','HOS','Assistant','Documents','Settings'])check(all.includes(name),`navigation ${name}`);
 check(/demo/i.test(all),'demo label'); check(/proposal/i.test(all),'design proposal label');
 check(/@media/.test(css),'responsive CSS');check(/focus/.test(css),'visible focus styles');
 check(!/(?:src|href)\s*=\s*["']https?:\/\//i.test(html),'no external assets');
 check(!/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new Function/.test(ui),'safe DOM rendering');
 const C=await import(path.join(root,'app/core.mjs'));
 const empty=C.initialState();eq(empty.version,1);eq(empty.trips,[]);eq(empty.activeTripId,null);eq(empty.favorites,[]);
 const demo=C.demoState();check(demo.trips.length>0,'demo trip');check(demo.trips.every(t=>t.synthetic===true),'fictional trip provenance');
 check(demo.trips.some(t=>t.id===demo.activeTripId),'valid active selection');
 if(includesStage(2)){const d=C.dashboard(demo);eq(d.trip.id,demo.activeTripId);eq(d.notes,d.trip.notes);eq(d.stops,d.trip.stops);eq(d.clocks,demo.hos);eq(C.dashboard(empty).trip,null);}
 if(includesStage(3)){
  const fields={...demo.trips[0],id:undefined,origin:'Fictional Origin',destination:'Fictional Destination',weight:42000};
  eq(C.validateTrip(fields),[]);check(C.validateTrip({...fields,weight:-1}).length>0,'negative weight');check(C.validateTrip({...fields,destination:''}).length>0,'destination required');
  check(C.validateTrip({...fields,pickupAt:'2026-10-01T09:00',pickupTimezone:''}).length>0,'appointment timezone');
  const s=C.saveTrip(empty,fields);eq(empty.trips.length,0,'immutable');eq(s.trips.length,1);eq(s.activeTripId,s.trips[0].id);
  const updated=C.saveTrip(s,{...s.trips[0],notes:'Updated note'});eq(updated.trips.length,1);eq(updated.trips[0].notes,'Updated note');
  const second=C.saveTrip(updated,{...fields,loadReference:'DEMO-TWO'});eq(second.trips.length,2);
  eq(C.selectTrip(second,second.trips[0].id).activeTripId,second.trips[0].id);
  rejects(()=>C.selectTrip(second,'missing'));eq(C.deleteTrip(s,s.activeTripId).trips.length,0);
  const store=memory();check(C.STORAGE_KEY.startsWith('routepilot.demo.'));check(C.saveState(store,s).ok);eq(C.loadState(store).state,s);
  store.setItem('unrelated','keep');store.setItem('routepilot.demo.extra','remove');check(C.deleteDemoData(store).ok);eq(store.getItem('unrelated'),'keep');eq(store.getItem(C.STORAGE_KEY),null);eq(store.getItem('routepilot.demo.extra'),null);eq(C.loadState(store).state.trips,[]);
  const denied={getItem(){throw Error('denied');},setItem(){throw Error('full');}};
  check(!C.saveState(denied,s).ok,'failed save');check(C.loadState(denied).error,'denied read');
  store.setItem(C.STORAGE_KEY,'{broken');check(C.loadState(store).error,'corrupt storage');
  eq(C.importState(C.exportState(s)),s);rejects(()=>C.importState('{broken'));rejects(()=>C.importState('{"schema":"wrong"}'));
  rejects(()=>C.importState('{"schema":"routepilot-demo","version":1,"data":{"__proto__":{"polluted":true}}}'));eq({}.polluted,undefined);
  rejects(()=>C.importState('x'.repeat(1048577)));
  check(/Delete All Demo Data/.test(all),'deletion control');check(!/localStorage\.clear\s*\(/.test(all),'scoped deletion');
 }
 if(includesStage(4)){
  const r=C.routeSummary(demo.trips[0]);eq(r.status,'unavailable');eq(r.provider,null);eq(r.miles,null);eq(r.eta,null);eq(r.restrictionsVerified,false);
  const pos={coords:{latitude:40,longitude:-90,accuracy:35},timestamp:1000000};eq(C.locationState(pos,1000100).status,'available');eq(C.locationState(pos,1200000).status,'stale');eq(C.locationState(pos,1000100).accuracy,35);rejects(()=>C.locationState({...pos,coords:{latitude:999,longitude:-90,accuracy:1}},1000100));
  check(/geolocation/.test(ui),'browser capability wired');check(/secure|HTTPS|localhost/i.test(all),'secure-context explanation');
  check(!/latitude|longitude/.test(JSON.stringify(C.demoState())),'no actual location in demo state');
 }
 if(includesStage(5)){
  const {facilities}=await import(path.join(root,'app/facilities.mjs'));
  for(const type of ['truck_stop','fuel','parking','rest_area','scale'])check(facilities.some(f=>f.type===type),type);
  check(facilities.every(f=>f.synthetic===true&&f.source),'facility provenance');
  check(facilities.every(f=>f.price===null&&f.parkingAvailability===null&&f.fuelCards===null&&f.hours===null),'unknown fields');
  for(const type of ['commercial','dot'])check(facilities.some(f=>f.scaleType===type),'scale distinction');
  check(C.filterFacilities(facilities,{type:'scale'}).every(f=>f.type==='scale'));
  const id=facilities[0].id;const fav=C.toggleFavorite(empty,id);check(fav.favorites.includes(id));check(!C.toggleFavorite(fav,id).favorites.includes(id));
  const stopped=C.addStop(demo,id);check(stopped.trips.find(t=>t.id===stopped.activeTripId).stops.includes(id));eq(C.addStop(stopped,id),stopped,'duplicate stop');rejects(()=>C.addStop(empty,id));
 }
 if(includesStage(6)){
  const inputs={drive:4.5,shift:6,break:0.5,cycle:30}, now='2026-09-28T06:00:00.000Z';const s=C.setHOS(empty,inputs,now);
  for(const k of Object.keys(inputs))eq(s.hos[k],inputs[k]);eq(s.hos.updatedAt,now);eq(empty.hos,null);
  for(const bad of [-1,Infinity,NaN,'',null,1000])rejects(()=>C.setHOS(empty,{...inputs,drive:bad},now));
  check(/manual/i.test(all)&&/ELD|compliance/.test(all),'manual limitation labels');
 }
 if(includesStage(7)){
  for(const phrase of ['Show my trip','Show my entered clocks','Show saved stops','Help me use this prototype']){const r=C.assistantCommand(demo,phrase);check(typeof r.reply==='string'&&r.reply.length>0,phrase);eq(r.state,demo);}
  const r=C.assistantCommand(demo,'Add a trip note: Bring demo paperwork');check(C.dashboard(r.state).notes.includes('Bring demo paperwork'));eq(C.dashboard(demo).notes,demo.trips.find(t=>t.id===demo.activeTripId).notes);
  const del=C.assistantCommand(demo,'Delete all demo data');check(del.requiresConfirmation);eq(del.state,demo);
  check(/limited|unsupported|not connected|unavailable|cannot/i.test(C.assistantCommand(demo,'What is the live fuel price?').reply),'unsupported honest fallback');
 }
 if(includesStage(8)){
  const V=await import(path.join(root,'app/voice.mjs'));eq(V.speechSupport({}),{recognition:false,synthesis:false});
  let starts=0,stops=0,aborts=0,cancels=0;
  class Recognition {start(){starts++;}stop(){stops++;}abort(){aborts++;}}
  const env={SpeechRecognition:Recognition,speechSynthesis:{cancel(){cancels++;},speak(){}},SpeechSynthesisUtterance:class {constructor(text){this.text=text;}}};
  const v=V.createSpeechController(env,{onText(){},onState(){},onError(){}});eq(starts,0);v.start({consent:false});eq(starts,0);v.start({consent:true});eq(starts,1);v.stop();check(stops>0);v.cancel();check(aborts>0);v.stopSpeaking();check(cancels>0);
  check(/external|remote|service/i.test(ui),'speech processing disclosure');
 }
 if(includesStage(9)){
  const p=C.parseLoadDocument('origin: Fictional Yard\ndestination: Fictional Depot\nloadReference: DEMO-17','load.txt');check(!p.error);eq(p.fields.origin,'Fictional Yard');eq(p.fields.destination,'Fictional Depot');
  const obj={type:'routepilot-load',version:1,synthetic:true,fields:{origin:'Mock A',destination:'Mock B',notes:'<img src=x onerror=alert(1)>'}};
  const parsed=C.parseLoadDocument(JSON.stringify(obj),'load.json');check(!parsed.error);eq(parsed.fields.notes,obj.fields.notes,'untrusted text remains inert data');
  check(C.parseLoadDocument('{broken','load.json').error);check(C.parseLoadDocument('x'.repeat(65537),'load.txt').error);check(C.parseLoadDocument('fake','load.pdf').error);check(C.parseLoadDocument('fake','load.png').error);
  check(!C.parseLoadDocument(read('app/samples/demo-load.txt'),'sample.txt').error);check(!C.parseLoadDocument(read('app/samples/demo-load.json'),'sample.json').error);
  check(/review|confirm/i.test(ui),'explicit review');
 }
 if(includesStage(10)){
  const s=C.updateSettings(empty,{units:'metric',largeText:true,reducedMotion:true,voiceEnabled:false,readAloud:false});eq(s.settings.units,'metric');eq(s.settings.largeText,true);rejects(()=>C.updateSettings(empty,{units:'nonsense'}));rejects(()=>C.updateSettings(empty,{largeText:'yes'}));
  const statuses=C.integrationStatus();check(statuses.length>=4);check(statuses.every(s=>['local','demo','unavailable','future'].includes(s.status)));check(statuses.some(s=>/rout/i.test(s.name)&&s.status==='unavailable'));
 }
 if(includesStage(11)){
  const scripts=fs.readdirSync(path.join(root,'app')).filter(f=>/\.(?:mjs|js)$/.test(f)).map(f=>read('app/'+f)).join('\n');
  check(!/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new Function/.test(scripts),'safe dynamic rendering');
  check(/label/i.test(html+ui),'form labels');check(/prefers-reduced-motion/.test(css),'motion accessibility');
  check(fs.existsSync(path.join(root,'tests')),'app tests exist');check(/manual|unverified|not run/i.test(read('MORNING_REPORT.md')),'manual check gaps recorded');
 }
 if(includesStage(12)){
  const docs=read('README.md')+'\n'+read('MORNING_REPORT.md');
  for(const text of ['127.0.0.1','automation/runner.py stop','.automation','localStorage'])check(docs.includes(text),`handoff ${text}`);
  check(/unavailable|not connected/i.test(docs));check(/test/i.test(docs));check(/\$10/.test(docs),'future subscription concept');
 }
 console.log(JSON.stringify({ok:true,stage,assertions:count}));
}catch(error){console.log(JSON.stringify({ok:false,stage,assertions:count,category:error?.code??'acceptance_failed',check:String(error?.message??'failed').split('\n')[0].slice(0,160)}));process.exitCode=1;}
