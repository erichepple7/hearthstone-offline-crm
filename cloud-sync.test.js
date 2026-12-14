const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');
const tableNames=['contacts','opportunities','listings','transactions','tasks','activities','action_plans','communication_drafts','marketing_items','transaction_checklist','transaction_documents','contact_documents','listing_documents','task_documents','general_documents','milestone_reminders','notifications','assistant_learning'];
function canonicalTransactionStatus(value){const status=String(value||'Under Contract').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');if(['cancel','canceled','cancelled','withdrawn'].includes(status))return 'Cancelled';if(['close','closed','sold','complete','completed'].includes(status))return 'Closed';if(status==='contingent')return 'Contingent';if(status==='delayed')return 'Delayed';return 'Under Contract'}
function blank(){return {version:1,tables:Object.fromEntries(tableNames.map(name=>[name,[]])),deleted:{}}}
function eventTarget(){const handlers=new Map();return {addEventListener(type,fn){const list=handlers.get(type)||[];list.push(fn);handlers.set(type,list)},dispatchEvent(event){(handlers.get(event.type)||[]).forEach(fn=>fn(event))}}}

function boot(diskState,options={}){
 const docs=new Map();
 const manifestPath='users/owner/crm/manifest-v3';
 const button={textContent:'',dataset:{},title:'',onclick:null,disabled:false};
 const store={crm_legacy_folded_v1:'1',crm_main_v2_folded_v1:'1',crm_last_cloud_backup:'2026-12-09',crm_public_publish_v2:'{}'};
 const counts={reads:0,writes:0,partReads:0,listens:0};
 let now=Date.now();
 const timers=[];
 const intervals=new Map();
 let timerSeq=0;
 function arm(id,at,fn){timers.push({id,at,fn})}
 function clearTimer(id){if(id==null)return;const interval=intervals.get(id);if(interval)interval.cancelled=true;for(const timer of timers)if(timer.id===id)timer.fn=null}
 function flushTimers(){for(let guard=0;guard<1000;guard++){const due=timers.filter(timer=>timer.fn&&timer.at<=now).sort((a,b)=>a.at-b.at||a.id-b.id);if(!due.length)return;const next=due[0],fn=next.fn;next.fn=null;fn()}throw new Error('timer flush did not settle')}
 class Clock extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}}
 let listener=null,listenError=null;
 const control={failGets:false,hangGets:false,failListens:false,silentListener:false};
 const clone=value=>JSON.parse(JSON.stringify(value));
 function manifest(){return docs.get(manifestPath)}
 function snapshot(meta){if(meta?.missing)return {exists:false,data:()=>undefined,metadata:{fromCache:false,hasPendingWrites:false}};const data=manifest();return {exists:data!=null,data:()=>data&&clone(data),metadata:{fromCache:!!meta?.fromCache,hasPendingWrites:!!meta?.hasPendingWrites}}}
 function deliver(meta){if(listener)listener(snapshot(meta))}
 function remember(path,value){counts.writes++;docs.set(path,clone(value));if(path===manifestPath){deliver({hasPendingWrites:true});queueMicrotask(()=>deliver())}}
 function noteGet(path){counts.reads++;if(String(path).includes('/crm/part-'))counts.partReads++}
 const firebase={
  initializeApp(){},
  firestore(){return {
   settings(){},
   doc(path){return {path,get:async()=>{if(control.hangGets)return new Promise(()=>{});if(control.failGets)throw Object.assign(new Error('Failed to fetch'),{code:'unavailable'});noteGet(path);await Promise.resolve();return {exists:docs.has(path),data:()=>docs.get(path)&&clone(docs.get(path))}},set:async value=>remember(path,value),delete:async()=>{docs.delete(path)},onSnapshot(fn,onError){counts.listens++;listener=fn;listenError=onError;const detach=()=>{if(listener===fn)listener=null};if(options.failListens||control.failListens){queueMicrotask(()=>{if(listener===fn)onError(Object.assign(new Error('net::ERR_PROXY_CONNECTION_FAILED'),{code:'unavailable'}))});return detach}if(control.silentListener)return detach;queueMicrotask(()=>deliver({fromCache:true}));queueMicrotask(()=>deliver({hasPendingWrites:true}));queueMicrotask(()=>deliver());return detach}}},
   collection(){return {doc(){return {get:async()=>({exists:false,data:()=>null}),set:async()=>{},delete:async()=>{}}},where(){return {onSnapshot(){return ()=>{}}}}}},
   runTransaction(fn){const tx={get:async ref=>{noteGet(ref.path);await Promise.resolve();return {exists:docs.has(ref.path),data:()=>docs.get(ref.path)&&clone(docs.get(ref.path))}},set(ref,value){remember(ref.path,value)},delete(ref){docs.delete(ref.path)}};return Promise.resolve(fn(tx))}
  }},
  auth(){return {setPersistence:async()=>{},signOut:async()=>{},onAuthStateChanged(){},GoogleAuthProvider:class{setCustomParameters(){}}}}
 };
 const windowTarget=eventTarget(),documentTarget=eventTarget();
 const context={console,URL,URLSearchParams,crypto,TextEncoder,Intl,structuredClone,Date:Clock,setTimeout(fn,ms){const id=++timerSeq;arm(id,now+Number(ms||0),fn);return id},clearTimeout:clearTimer,setInterval(fn,ms){const id=++timerSeq,record={cancelled:false};intervals.set(id,record);const schedule=()=>{if(record.cancelled)return;arm(id,now+Number(ms||0),()=>{if(record.cancelled)return;fn();schedule()})};schedule();return id},clearInterval:clearTimer,queueMicrotask,addEventListener:windowTarget.addEventListener,dispatchEvent:windowTarget.dispatchEvent,localStorage:{getItem:key=>store[key]??null,setItem(key,value){store[key]=String(value)},removeItem(key){delete store[key]}},location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/'},document:{visibilityState:'visible',addEventListener:documentTarget.addEventListener.bind(documentTarget),dispatchEvent:documentTarget.dispatchEvent.bind(documentTarget),querySelector(){return button},createElement(){return button}},navigator:{onLine:true},CustomEvent:class CustomEvent{constructor(type){this.type=type}},firebase,crmSyncLogic:logic};
 context.window=context;context.globalThis=context;
 const disk={value:clone(diskState)};
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});
 context.read=async()=>context.seed(clone(disk.value));
 context.write=async value=>{if(logic.sameCloudState(disk.value,value))return value;disk.value=clone(value);context.document.dispatchEvent(new context.CustomEvent('crm:local-write'));return value};
 context.localDateKey=()=>'2026-12-09';
 vm.runInContext(fs.readFileSync('./cloud-sync.js','utf8'),context,{filename:'cloud-sync.js'});
 async function settle(){let last=-1;for(let i=0;i<40;i++){flushTimers();for(let j=0;j<8;j++)await Promise.resolve();if(counts.reads===last&&timers.every(timer=>!timer.fn||timer.at>now))return;last=counts.reads}}
 async function advance(ms){const end=now+ms;while(now<end){const pending=timers.filter(timer=>timer.fn&&timer.at>now).sort((a,b)=>a.at-b.at);now=pending.length?Math.min(pending[0].at,end):end;await settle();if(!pending.length)break}now=end;await settle()}
 return {context,docs,manifestPath,counts,button,disk,deliver,settle,advance,control,drop(){if(listenError)listenError(Object.assign(new Error('ERR_HTTP2_PING_FAILED'),{code:'unavailable'}))},replay(){deliver();deliver({fromCache:true});deliver({hasPendingWrites:true});deliver({missing:true})}};
}

function publish(harness,state){
 const payload=logic.cloudPayload(state);
 const pieces=logic.splitCloudState(payload);
 const chunks=Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash]));
 harness.docs.set(harness.manifestPath,{format:3,hashVersion:2,chunks,content:logic.shortHash(payload)});
 for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
 return chunks;
}
function seededCrm(options){
 const state=blank();
 for(let id=1;id<=40;id++)state.tables.contacts.push({id,first_name:'Client'+id,notes:'n'.repeat(80),roles:['Buyer'],source:'Referral',created_at:'2026-01-01T00:00:00.000Z',_modified_at:'2026-01-01T00:00:00.000Z'});
 state.tables.tasks.push({id:7,title:'Call client',contact_id:1,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z',created_at:'2026-12-01T00:00:00.000Z',due_at:'2026-12-08T09:00'});
 state.deleted={tasks:{4:'2026-12-08T15:00:00.000Z'}};
 const harness=boot(state,options);
 const seeded=harness.context.seed(JSON.parse(JSON.stringify(state)));
 harness.disk.value=JSON.parse(JSON.stringify(seeded));
 const payload=logic.cloudPayload(seeded);
 const pieces=logic.splitCloudState(payload);
 harness.docs.set(harness.manifestPath,{format:3,chunks:Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash])),content:logic.shortHash(payload)});
 for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
 return harness;
}
function wait(ms){return new Promise(resolve=>setTimeout(resolve,ms))}
function isSyncedLabel(text){return /^✓ Synced \d{1,2}:\d{2} [AP]M$/.test(String(text||''))}
function chicagoTime(ms){return new Date(ms).toLocaleTimeString('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit'}).replace(/\u202f|\u00a0/g,' ').replace(/\s+/g,' ').trim()}
async function untilSettled(harness){for(let i=0;i<50;i++){await harness.settle();if(!harness.context.crmSyncBlocked()&&isSyncedLabel(harness.button.textContent))return;await wait(10)}return}

async function test(name,fn){try{await fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

(async()=>{
 await test('a fresh load of an existing cloud copy survives snapshot echoes without writing or pausing',async()=>{
  const harness=seededCrm();
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  harness.context.dispatchEvent({type:'pageshow'});
  for(let i=0;i<40;i++){harness.deliver();harness.deliver({fromCache:true});harness.deliver({hasPendingWrites:true});harness.deliver({missing:true})}
  await untilSettled(harness);
  assert.strictEqual(harness.counts.writes,0);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.disk.value.tables.tasks.find(task=>task.id===7).status,'completed');
  assert.strictEqual(harness.disk.value.deleted.tasks['4'],'2026-12-08T15:00:00.000Z');
 });

 await test('one real save stays synced through its own echo and a dropped Listen',async()=>{
  const harness=seededCrm();
  harness.disk.value.tables.contacts[0].notes='changed on this device';
  harness.disk.value.tables.contacts[0]._modified_at='2026-12-09T18:00:00.000Z';
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  for(let i=0;i<20;i++)harness.deliver();
  await untilSettled(harness);
  const saved=harness.counts.writes;
  assert.ok(saved>0&&saved<8,`expected one small save, got ${saved} writes`);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  for(let i=0;i<10;i++){harness.replay();await harness.settle()}
  harness.drop();
  await harness.advance(2500);
  for(let i=0;i<10;i++)harness.replay();
  await harness.settle();
  assert.strictEqual(harness.counts.writes,saved);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.ok(JSON.stringify([...harness.docs.values()]).includes('changed on this device'));
  assert.strictEqual(harness.disk.value.deleted.tasks['4'],'2026-12-08T15:00:00.000Z');
 });

 await test('repeated proxy Listen failures end on Synced with bounded idle reads and no writes',async()=>{
  const harness=seededCrm({failListens:true});
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  assert.strictEqual(harness.counts.partReads,0);
  assert.strictEqual(harness.counts.writes,0);
  assert.strictEqual(harness.button.textContent,'Sync failed, retrying');
  assert.strictEqual(harness.button.disabled,false);
  await harness.advance(5*60*1000);
  assert.ok(harness.counts.reads>=3&&harness.counts.reads<20,`idle reads ${harness.counts.reads}`);
  assert.strictEqual(harness.counts.partReads,0);
  assert.strictEqual(harness.counts.writes,0);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.button.disabled,false);
 });

 await test('unchanged cloud reads pause before they can drain the daily limit',async()=>{
  const harness=seededCrm();
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  for(let i=0;i<310;i++)harness.context.crmNoteFirestoreUse('reads',1);
  assert.strictEqual(harness.context.crmSyncBlocked(),true);
  assert.match(harness.button.title,/Cloud reads were repeating without any new changes/);
  assert.strictEqual(harness.counts.writes,0);
  assert.strictEqual(harness.button.textContent,'Sync paused — saved here');
 });
 await test('task defaults added on read do not keep rereading a cloud manifest that already matches',async()=>{
  const base=blank();
  base.tables.tasks.push({id:7,title:'Call client',status:'open',contact_id:1,created_at:'2026-12-01T00:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z',due_at:'2026-12-08T09:00'});
  const harness=boot(base);
  const warmed=harness.context.seed(JSON.parse(JSON.stringify(base)));
  base.tables.action_plans=warmed.tables.action_plans;
  harness.disk.value=JSON.parse(JSON.stringify(base));
  const payload=logic.cloudPayload(JSON.parse(JSON.stringify(base)));
  const pieces=logic.splitCloudState(payload);
  harness.docs.set(harness.manifestPath,{format:3,chunks:Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash])),content:logic.shortHash(payload)});
  for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.counts.writes,0);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.strictEqual(harness.counts.partReads,0);
  const parts=harness.counts.partReads,reads=harness.counts.reads;
  for(let i=0;i<20;i++)harness.deliver();
  await harness.advance(5*60*1000);
  for(let i=0;i<20;i++)harness.deliver();
  await harness.settle();
  assert.strictEqual(harness.counts.partReads,parts);
  assert.strictEqual(harness.counts.writes,0);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.button.disabled,false);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.ok(harness.counts.reads<reads+50,`later reads ${harness.counts.reads-reads}`);
 });
 await test('idle timers leave every part hash equal and do not start another sync',async()=>{
  const base=blank();
  base.tables.contacts.push({id:1,first_name:'Ada',last_name:'Lovelace',roles:['Seller','Buyer'],last_contact:'2026-12-08T00:00:00.000Z',updated_at:'2026-12-01T00:00:00.000Z',_modified_at:'2026-12-01T00:00:00.000Z'});
  base.tables.transactions.push({id:1,property:'1 Oak',status:'Under Contract',inspection_date:'2026-12-20',_modified_at:'2026-12-01T00:00:00.000Z',updated_at:'2026-12-01T00:00:00.000Z'});
  base.tables.transaction_checklist.push({id:3,transaction_id:1,title:'Inspection',due_date:'2026-12-20',status:'open',notes:'Recognized contract deadline. Verify against the signed agreement.',updated_at:'2026-12-01T00:00:00.000Z',_modified_at:'2026-12-01T00:00:00.000Z'});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  harness.disk.value=JSON.parse(JSON.stringify(seeded));
  const payload=logic.cloudPayload(seeded);
  const pieces=logic.splitCloudState(payload);
  const chunks=Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash]));
  harness.docs.set(harness.manifestPath,{format:3,chunks,content:logic.shortHash(payload)});
  for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(logic.manifestChunkDiff(harness.disk.value,chunks).matches,true);
  const reads=harness.counts.reads,parts=harness.counts.partReads,writes=harness.counts.writes;
  let ticks=0;
  harness.context.setInterval(()=>{
   ticks++;
   const state=JSON.parse(JSON.stringify(harness.disk.value));
   const stamp=new Date().toISOString();
   for(const row of [...state.tables.contacts,...state.tables.transaction_checklist]){row.updated_at=stamp;row._modified_at=stamp}
   harness.context.write(state);
   harness.context.localApi('/transactions/1/checklist');
   harness.context.localApi('/contacts/1',{method:'PUT',body:JSON.stringify({first_name:'Ada',updated_at:stamp})});
  },60000);
  await harness.advance(10*60*1000);
  await harness.settle();
  assert.ok(ticks>=10,`timers fired ${ticks}`);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.button.disabled,false);
  assert.strictEqual(harness.counts.writes,writes);
  assert.strictEqual(harness.counts.partReads,parts);
  assert.ok(harness.counts.reads<reads+3,`idle reads grew by ${harness.counts.reads-reads}`);
  assert.strictEqual(logic.manifestChunkDiff(harness.disk.value,chunks).matches,true);
  assert.strictEqual(harness.context.localStorage.getItem('crm_cloud_pending_changes'),null);
 });
 await test('a manual last contact edit uploads and round-trips with updated_at and listing address',async()=>{
  const harness=seededCrm();
  const contact=harness.disk.value.tables.contacts[0];
  contact.last_contact='2026-12-06';
  contact.updated_at='2026-12-06T15:00:00.000Z';
  contact._modified_at='2026-12-06T15:00:00.000Z';
  harness.disk.value.tables.tasks.push({id:21,title:'Send flyer',contact_id:contact.id,status:'open',listing_address:'18 Pine Street',created_at:'2026-12-01T00:00:00.000Z',_modified_at:'2026-12-06T15:00:00.000Z',updated_at:'2026-12-06T15:00:00.000Z'});
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.ok(harness.counts.writes>0);
  const stored=JSON.stringify([...harness.docs.values()]);
  assert.ok(stored.includes('2026-12-06'),stored);
  assert.ok(stored.includes('2026-12-06T15:00:00.000Z'),stored);
  assert.ok(stored.includes('18 Pine Street'),stored);
  const again=logic.assembleCloudState([...harness.docs.entries()].filter(([path])=>path.includes('/crm/part-')).map(([path,doc])=>({id:path.split('part-')[1],body:doc.body})));
  assert.strictEqual(again.tables.contacts.find(item=>item.id===contact.id).last_contact,'2026-12-06');
  assert.strictEqual(again.tables.contacts.find(item=>item.id===contact.id).updated_at,'2026-12-06T15:00:00.000Z');
  assert.strictEqual(again.tables.tasks.find(item=>item.id===21).listing_address,'18 Pine Street');
 });
 await test('another device contact edit is not hidden when this device has no cached part',async()=>{
  const harness=seededCrm();
  const manifest=harness.docs.get(harness.manifestPath);
  const id=Object.keys(manifest.chunks).find(key=>key.startsWith('t_contacts'));
  const partPath='users/owner/crm/part-'+id;
  const body=JSON.parse(JSON.stringify(harness.docs.get(partPath).body));
  const row=body.find(item=>item&&item.first_name);
  row.first_name='FromDeviceB';
  row.updated_at='2026-12-09T20:00:00.000Z';
  row._modified_at='2026-12-09T20:00:00.000Z';
  harness.docs.set(partPath,{body});
  manifest.chunks[id]=logic.shortHash(body);
  manifest.hashVersion=2;
  harness.docs.set(harness.manifestPath,manifest);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  const savedBody=harness.docs.get(partPath).body;
  const saved=harness.docs.get(harness.manifestPath);
  assert.ok(JSON.stringify(savedBody).includes('FromDeviceB'));
  assert.strictEqual(saved.chunks[id],logic.shortHash(savedBody));
  assert.ok(harness.counts.partReads>=1);
 });
 await test('an old manifest hash is rewritten once and does not keep checking',async()=>{
  const harness=seededCrm();
  const manifest=harness.docs.get(harness.manifestPath);
  const pieces=logic.splitCloudState(logic.cloudPayload(harness.disk.value));
  const contacts=pieces.find(piece=>String(piece.id).startsWith('t_contacts'));
  assert.ok(contacts);
  manifest.chunks[contacts.id]=logic.legacyShortHash(contacts.body);
  delete manifest.hashVersion;
  harness.docs.set(harness.manifestPath,manifest);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await harness.settle();
  for(let i=0;i<10;i++)harness.deliver();
  await harness.advance(5*60*1000);
  for(let i=0;i<10;i++)harness.deliver();
  await harness.settle();
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.ok(harness.counts.writes<=1,`writes ${harness.counts.writes}`);
  assert.ok(harness.counts.reads<=3,`reads ${harness.counts.reads}`);
  const saved=harness.docs.get(harness.manifestPath);
  assert.strictEqual(saved.hashVersion,2);
  assert.strictEqual(saved.chunks[contacts.id],logic.shortHash(contacts.body));
 });
 await test('a later last contact uploads once and the stored hashes then all agree',async()=>{
  const base=blank();
  base.tables.contacts.push({id:1,first_name:'Matt',last_name:'Example',roles:['Buyer'],notes:'Keep me',last_contact:'2026-12-01T00:00:00.000Z',updated_at:'2026-12-08T00:00:00.000Z',_modified_at:'2026-12-08T00:00:00.000Z'});
  base.tables.activities.push({id:4,contact_id:1,type:'Call',subject:'Called',occurred_at:'2026-12-06T15:00:00.000Z',created_at:'2026-12-06T15:00:00.000Z',_modified_at:'2026-12-06T15:00:00.000Z'});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  assert.strictEqual(seeded.tables.contacts[0].last_contact,'2026-12-06T15:00:00.000Z');
  const stored=JSON.parse(JSON.stringify(seeded));
  stored.tables.contacts[0].last_contact='2026-12-01T00:00:00.000Z';
  harness.disk.value=stored;
  const payload=logic.cloudPayload(stored);
  const pieces=logic.splitCloudState(payload);
  harness.docs.set(harness.manifestPath,{format:3,hashVersion:2,chunks:Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash])),content:logic.shortHash(payload)});
  for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const savedContact=logic.assembleCloudState([...harness.docs.entries()].filter(([path])=>path.includes('/crm/part-')).map(([path,doc])=>({id:path.split('part-')[1],body:doc.body}))).tables.contacts.find(item=>item.id===1);
  assert.strictEqual(savedContact.last_contact,'2026-12-06T15:00:00.000Z');
  assert.strictEqual(savedContact.notes,'Keep me');
  const manifest=harness.docs.get(harness.manifestPath);
  const contactId=Object.keys(manifest.chunks).find(key=>key.startsWith('t_contacts'));
  const savedBody=harness.docs.get('users/owner/crm/part-'+contactId).body;
  assert.strictEqual(manifest.chunks[contactId],logic.shortHash(savedBody));
  const report=logic.hashReport(harness.context.seed(JSON.parse(JSON.stringify(harness.disk.value))),manifest.chunks);
  assert.strictEqual(report.matches,true);
  assert.strictEqual(report.matches,report.parts.every(row=>row.same));
  assert.ok(!report.parts.some(row=>row.same===false));
  const writes=harness.counts.writes;
  await harness.advance(5*60*1000);
  await harness.settle();
  assert.strictEqual(harness.counts.writes,writes);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
 });
 await test('a transaction save updates linked pipeline fields and another reconcile does not write',async()=>{
  const stamp='2026-12-01T00:00:00.000Z';
  const base=blank();
  base.tables.contacts.push({id:1,first_name:'Sam',last_name:'Seller',roles:[],updated_at:stamp,_modified_at:stamp},{id:2,first_name:'Bea',last_name:'Buyer',roles:['Buyer'],updated_at:stamp,_modified_at:stamp});
  base.tables.opportunities.push({id:12,contact_id:2,type:'buyer',stage:'New Lead',title:'Buyer opportunity',value:0,status:'active',details:{},updated_at:stamp,_modified_at:stamp});
  base.tables.listings.push({id:5,address:'1 Oak',status:'Active',seller_id:null,co_seller_id:null,current_price:400000,year_built:1990,updated_at:stamp,_modified_at:stamp});
  base.tables.transactions.push({id:9,property:'1 Oak',listing_id:5,status:'Under Contract',seller_id:null,co_seller_id:null,buyer_id:null,co_buyer_id:null,contract_price:0,year_built:1990,representation_side:'Seller',seller_agent_id:'me',inspection_date:'2026-12-20',notes:'Existing notes',updated_at:stamp,_modified_at:stamp});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  harness.disk.value=JSON.parse(JSON.stringify(seeded));
  publish(harness,seeded);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const before=harness.counts.writes;
  await harness.context.localApi('/transactions/9',{method:'PUT',body:JSON.stringify({seller_id:1,buyer_id:2,contract_price:410000,listing_id:5,notes:'Existing notes'})});
  await harness.context.localApi('/contacts/reconcile-pipelines',{method:'POST',body:'{}'});
  await harness.advance(2000);
  await untilSettled(harness);
  const seller=harness.disk.value.tables.contacts.find(item=>item.id===1);
  const sellerOpp=harness.disk.value.tables.opportunities.find(item=>item.contact_id===1&&String(item.type).toLowerCase()==='seller');
  const buyerOpp=harness.disk.value.tables.opportunities.find(item=>item.contact_id===2&&String(item.type).toLowerCase()==='buyer');
  const listing=harness.disk.value.tables.listings.find(item=>item.id===5);
  assert.ok(seller.roles.some(role=>String(role).toLowerCase()==='seller'));
  assert.strictEqual(Number(seller.seller_pipeline_value),410000);
  assert.strictEqual(sellerOpp.stage,'Under Contract');
  assert.strictEqual(sellerOpp.status,'active');
  assert.strictEqual(buyerOpp.stage,'Under Contract');
  assert.strictEqual(Number(listing.seller_id),1);
  assert.ok(harness.counts.writes>before);
  const settled=harness.counts.writes;
  await harness.context.localApi('/contacts/reconcile-pipelines',{method:'POST',body:'{}'});
  await harness.context.localApi('/contacts/reconcile-pipelines',{method:'POST',body:'{}'});
  await harness.advance(2000);
  await harness.settle();
  assert.strictEqual(harness.counts.writes,settled);
  assert.strictEqual(harness.context.localStorage.getItem('crm_cloud_pending_changes'),null);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
 });
 await test('viewing an imported transaction creates its deadline checklist once',async()=>{
  const stamp='2026-12-01T00:00:00.000Z';
  const base=blank();
  base.tables.transactions.push({id:9,property:'1 Oak',status:'Under Contract',inspection_date:'2026-12-20',closing_date:'2027-01-15',representation_side:'Seller',seller_agent_id:'me',notes:'Imported',updated_at:stamp,_modified_at:stamp});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  harness.disk.value=JSON.parse(JSON.stringify(seeded));
  publish(harness,seeded);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const before=harness.counts.writes;
  const first=await harness.context.localApi('/transactions/9/checklist');
  await harness.advance(2000);
  await untilSettled(harness);
  assert.ok(first.some(item=>item.title==='Inspection'&&item.due_date==='2026-12-20'));
  assert.ok(first.some(item=>item.title==='Closing'&&String(item.due_date).startsWith('2027-01-15')));
  assert.ok(harness.counts.writes>before);
  const cloud=logic.assembleCloudState([...harness.docs.entries()].filter(([path])=>path.includes('/crm/part-')).map(([path,doc])=>({id:path.split('part-')[1],body:doc.body})));
  assert.ok(cloud.tables.transaction_checklist.some(item=>item.title==='Inspection'));
  assert.ok(cloud.tables.transaction_checklist.some(item=>item.title==='Closing'));
  const settled=harness.counts.writes;
  const second=await harness.context.localApi('/transactions/9/checklist');
  await harness.context.localApi('/transactions/9/checklist');
  await harness.advance(2000);
  await harness.settle();
  assert.strictEqual(second.length,first.length);
  assert.strictEqual(harness.counts.writes,settled);
  assert.strictEqual(harness.context.localStorage.getItem('crm_cloud_pending_changes'),null);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
 });
 await test('clearing a deadline removes its open checklist item once',async()=>{
  const stamp='2026-12-01T00:00:00.000Z';
  const base=blank();
  base.tables.transactions.push({id:9,property:'1 Oak',status:'Under Contract',inspection_date:null,representation_side:'Seller',seller_agent_id:'me',notes:'Imported',updated_at:stamp,_modified_at:stamp});
  base.tables.transaction_checklist.push({id:3,transaction_id:9,title:'Inspection',due_date:'2026-12-20',status:'open',notes:'Recognized contract deadline. Verify against the signed agreement.',updated_at:stamp,_modified_at:stamp});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  harness.disk.value=JSON.parse(JSON.stringify(seeded));
  publish(harness,seeded);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const before=harness.counts.writes;
  const items=await harness.context.localApi('/transactions/9/checklist');
  await harness.advance(2000);
  await untilSettled(harness);
  assert.strictEqual(items.length,0);
  assert.ok(harness.disk.value.deleted.transaction_checklist['3']);
  assert.ok(harness.counts.writes>before);
  const cloud=logic.assembleCloudState([...harness.docs.entries()].filter(([path])=>path.includes('/crm/part-')).map(([path,doc])=>({id:path.split('part-')[1],body:doc.body})));
  assert.ok(!(cloud.tables.transaction_checklist||[]).some(item=>item.id===3));
  assert.ok(cloud.deleted.transaction_checklist['3']);
  const resurrected=logic.mergeCrm(JSON.parse(JSON.stringify(harness.disk.value)),{tables:{transaction_checklist:[{id:3,transaction_id:9,title:'Inspection',due_date:'2026-12-20',status:'open',_modified_at:'2026-12-09T00:00:00.000Z'}]}},{tableNames,canonicalTransactionStatus});
  assert.ok(!(resurrected.tables.transaction_checklist||[]).some(item=>item.id===3));
  const settled=harness.counts.writes;
  const again=await harness.context.localApi('/transactions/9/checklist');
  await harness.advance(2000);
  await harness.settle();
  assert.strictEqual(again.length,0);
  assert.strictEqual(harness.counts.writes,settled);
  assert.strictEqual(harness.context.localStorage.getItem('crm_cloud_pending_changes'),null);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
 });
 await test('viewing a contact, pipeline, transaction list, or checklist repeatedly does not sync',async()=>{
  const stamp='2026-12-01T00:00:00.000Z';
  const base=blank();
  base.tables.contacts.push({id:1,first_name:'Ada',last_name:'Lovelace',roles:['Buyer'],updated_at:stamp,_modified_at:stamp});
  base.tables.opportunities.push({id:12,contact_id:1,type:'buyer',stage:'New Lead',title:'Buyer opportunity',value:0,status:'active',details:{},updated_at:stamp,_modified_at:stamp});
  base.tables.transactions.push({id:9,property:'1 Oak',status:'Under Contract',inspection_date:'2026-12-20',representation_side:'Seller',seller_agent_id:'me',notes:'Ready',updated_at:stamp,_modified_at:stamp});
  base.tables.transaction_checklist.push({id:3,transaction_id:9,title:'Inspection',due_date:'2026-12-20',status:'open',notes:'Recognized contract deadline. Verify against the signed agreement.',updated_at:stamp,_modified_at:stamp});
  const harness=boot(base);
  const seeded=harness.context.seed(JSON.parse(JSON.stringify(base)));
  harness.disk.value=JSON.parse(JSON.stringify(seeded));
  publish(harness,seeded);
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const writes=harness.counts.writes;
  for(let i=0;i<3;i++){
   await harness.context.localApi('/contacts/reconcile-pipelines',{method:'POST',body:'{}'});
   await harness.context.localApi('/transactions/9/checklist');
   await harness.context.localApi('/contacts');
   await harness.context.localApi('/contacts/1');
   await harness.context.localApi('/opportunities');
   await harness.context.localApi('/transactions');
   await harness.context.localApi('/listings');
  }
  await harness.advance(2000);
  await harness.settle();
  assert.strictEqual(harness.counts.writes,writes);
  assert.strictEqual(harness.context.localStorage.getItem('crm_cloud_pending_changes'),null);
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
  assert.strictEqual(harness.disk.value.tables.transaction_checklist.find(item=>item.id===3).title,'Inspection');
 });
 await test('the sync label names the Chicago confirmation and does not stay Synced after an error or a timeout',async()=>{
  const harness=seededCrm();
  harness.context.crmSwCache='eric-hepple-crm-v300';
  harness.context.crmAppVersion='239';
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  const confirmed=harness.context.crmSyncStatus();
  const chicago=chicagoTime(confirmed.lastConfirmedServerAt);
  const utc=new Date(confirmed.lastConfirmedServerAt).toLocaleTimeString('en-US',{timeZone:'UTC',hour:'numeric',minute:'2-digit'}).replace(/\u202f|\u00a0/g,' ').replace(/\s+/g,' ').trim();
  assert.strictEqual(harness.button.textContent,`✓ Synced ${chicago}`);
  assert.notStrictEqual(chicago,utc);
  assert.match(confirmed.build,/eric-hepple-crm-v300/);
  assert.match(confirmed.build,/app\.js\?v=239/);
  assert.match(confirmed.build,new RegExp(`Last successful pull ${chicago.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}`));
  assert.match(fs.readFileSync('./cloud-sync.js','utf8'),/syncBuildSummary\(\)/);
  harness.drop();
  assert.strictEqual(harness.button.textContent,'Sync failed, retrying');
  harness.control.silentListener=true;
  harness.control.failGets=true;
  await harness.advance(61000);
  harness.context.dispatchEvent({type:'focus'});
  await harness.settle();
  assert.strictEqual(harness.button.textContent,`Not synced since ${chicago}`);
 });

 await test('a sync that never finishes stops claiming Synced',async()=>{
  const harness=seededCrm();
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  harness.control.hangGets=true;
  harness.context.document.dispatchEvent(new harness.context.CustomEvent('crm:local-write'));
  await harness.advance(46000);
  assert.strictEqual(harness.button.textContent,'Sync failed, retrying');
  assert.doesNotMatch(harness.button.textContent,/✓ Synced/);
 });

 await test('returning to the tab after a minute rechecks the cloud while the listener still looks attached',async()=>{
  const harness=seededCrm();
  await harness.context.connectCloud({email:'erichepple7@gmail.com',uid:'owner'});
  await untilSettled(harness);
  assert.strictEqual(harness.context.crmSyncStatus().listenerAttached,true);
  const reads=harness.counts.reads,listens=harness.counts.listens;
  harness.context.dispatchEvent({type:'pageshow'});
  harness.context.dispatchEvent({type:'focus'});
  harness.context.document.dispatchEvent({type:'visibilitychange'});
  await harness.settle();
  assert.strictEqual(harness.counts.reads,reads);
  assert.strictEqual(harness.counts.listens,listens);
  const manifest=harness.docs.get(harness.manifestPath);
  const id=Object.keys(manifest.chunks).find(key=>key.startsWith('t_contacts'));
  const partPath='users/owner/crm/part-'+id;
  const body=JSON.parse(JSON.stringify(harness.docs.get(partPath).body));
  const row=body.find(item=>item&&item.first_name);
  row.first_name='FromPhone';
  row.updated_at='2026-12-13T20:00:00.000Z';
  row._modified_at='2026-12-13T20:00:00.000Z';
  harness.docs.set(partPath,{body});
  manifest.chunks[id]=logic.shortHash(body);
  harness.docs.set(harness.manifestPath,manifest);
  await harness.advance(61000);
  harness.context.document.dispatchEvent({type:'visibilitychange'});
  await untilSettled(harness);
  assert.ok(harness.counts.reads>reads,`reads ${harness.counts.reads} from ${reads}`);
  assert.ok(harness.counts.listens>listens,`listens ${harness.counts.listens} from ${listens}`);
  assert.ok(JSON.stringify(harness.disk.value).includes('FromPhone'));
  assert.ok(isSyncedLabel(harness.button.textContent),harness.button.textContent);
 });
 console.log('all cloud sync tests passed');
})().catch(error=>{console.error(error);process.exit(1)});
