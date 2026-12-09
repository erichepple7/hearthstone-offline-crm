const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');
const tableNames=['contacts','opportunities','listings','transactions','tasks','activities','action_plans','communication_drafts','marketing_items','transaction_checklist','transaction_documents','contact_documents','listing_documents','task_documents','general_documents','milestone_reminders','notifications','assistant_learning'];
function canonicalTransactionStatus(value){const status=String(value||'Under Contract').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');if(['cancel','canceled','cancelled','withdrawn'].includes(status))return 'Cancelled';if(['close','closed','sold','complete','completed'].includes(status))return 'Closed';if(status==='contingent')return 'Contingent';if(status==='delayed')return 'Delayed';return 'Under Contract'}
function blank(){return {version:1,tables:Object.fromEntries(tableNames.map(name=>[name,[]])),deleted:{}}}
function eventTarget(){const handlers=new Map();return {addEventListener(type,fn){const list=handlers.get(type)||[];list.push(fn);handlers.set(type,list)},dispatchEvent(event){(handlers.get(event.type)||[]).forEach(fn=>fn(event))}}}

function boot(diskState){
 const docs=new Map();
 const manifestPath='users/owner/crm/manifest-v3';
 const button={textContent:'',dataset:{},title:'',onclick:null,disabled:false};
 const store={crm_legacy_folded_v1:'1',crm_main_v2_folded_v1:'1',crm_last_cloud_backup:'2026-12-09',crm_public_publish_v2:'{}'};
 const counts={reads:0,writes:0};
 let listener=null,listenError=null;
 const clone=value=>JSON.parse(JSON.stringify(value));
 function manifest(){return docs.get(manifestPath)}
 function snapshot(meta){if(meta?.missing)return {exists:false,data:()=>undefined,metadata:{fromCache:false,hasPendingWrites:false}};const data=manifest();return {exists:data!=null,data:()=>data&&clone(data),metadata:{fromCache:!!meta?.fromCache,hasPendingWrites:!!meta?.hasPendingWrites}}}
 function deliver(meta){if(listener)listener(snapshot(meta))}
 function remember(path,value){counts.writes++;docs.set(path,clone(value));if(path===manifestPath){deliver({hasPendingWrites:true});queueMicrotask(()=>deliver())}}
 const firebase={
  initializeApp(){},
  firestore(){return {
   doc(path){return {path,get:async()=>{counts.reads++;await Promise.resolve();return {exists:docs.has(path),data:()=>docs.get(path)&&clone(docs.get(path))}},set:async value=>remember(path,value),delete:async()=>{docs.delete(path)},onSnapshot(fn,onError){listener=fn;listenError=onError;queueMicrotask(()=>deliver({fromCache:true}));queueMicrotask(()=>deliver({hasPendingWrites:true}));queueMicrotask(()=>deliver());return ()=>{if(listener===fn)listener=null}}}},
   collection(){return {doc(){return {get:async()=>({exists:false,data:()=>null}),set:async()=>{},delete:async()=>{}}},where(){return {onSnapshot(){return ()=>{}}}}}},
   runTransaction(fn){const tx={get:async ref=>{counts.reads++;await Promise.resolve();return {exists:docs.has(ref.path),data:()=>docs.get(ref.path)&&clone(docs.get(ref.path))}},set(ref,value){remember(ref.path,value)},delete(ref){docs.delete(ref.path)}};return Promise.resolve(fn(tx))}
  }},
  auth(){return {setPersistence:async()=>{},signOut:async()=>{},onAuthStateChanged(){},GoogleAuthProvider:class{setCustomParameters(){}}}}
 };
 const windowTarget=eventTarget();
 const context={console,URL,URLSearchParams,crypto,TextEncoder,Intl,structuredClone,setTimeout,clearTimeout,setInterval:()=>1,clearInterval(){},queueMicrotask,addEventListener:windowTarget.addEventListener,dispatchEvent:windowTarget.dispatchEvent,localStorage:{getItem:key=>store[key]??null,setItem(key,value){store[key]=String(value)},removeItem(key){delete store[key]}},location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/'},document:{addEventListener(){},querySelector(){return button},createElement(){return button},dispatchEvent(){}},navigator:{onLine:true},CustomEvent:class CustomEvent{constructor(type){this.type=type}},firebase,crmSyncLogic:logic};
 context.window=context;context.globalThis=context;
 const disk={value:clone(diskState)};
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});
 context.read=async()=>context.seed(clone(disk.value));
 context.write=async value=>{disk.value=clone(value);return value};
 context.localDateKey=()=>'2026-12-09';
 vm.runInContext(fs.readFileSync('./cloud-sync.js','utf8'),context,{filename:'cloud-sync.js'});
 return {context,docs,manifestPath,counts,button,disk,deliver,drop(){if(listenError)listenError(Object.assign(new Error('ERR_HTTP2_PING_FAILED'),{code:'unavailable'}))},replay(){deliver();deliver({fromCache:true});deliver({hasPendingWrites:true});deliver({missing:true})}};
}

function seededCrm(){
 const state=blank();
 for(let id=1;id<=40;id++)state.tables.contacts.push({id,first_name:'Client'+id,notes:'n'.repeat(80),roles:['Buyer'],source:'Referral',created_at:'2026-01-01T00:00:00.000Z',_modified_at:'2026-01-01T00:00:00.000Z'});
 state.tables.tasks.push({id:7,title:'Call client',contact_id:1,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z',created_at:'2026-12-01T00:00:00.000Z',due_at:'2026-12-08T09:00'});
 state.deleted={tasks:{4:'2026-12-08T15:00:00.000Z'}};
 const harness=boot(state);
 const seeded=harness.context.seed(JSON.parse(JSON.stringify(state)));
 harness.disk.value=JSON.parse(JSON.stringify(seeded));
 const payload=logic.cloudPayload(seeded);
 const pieces=logic.splitCloudState(payload);
 harness.docs.set(harness.manifestPath,{format:3,chunks:Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash])),content:logic.shortHash(payload)});
 for(const piece of pieces)harness.docs.set('users/owner/crm/part-'+piece.id,{body:piece.body});
 return harness;
}
function wait(ms){return new Promise(resolve=>setTimeout(resolve,ms))}
async function untilSettled(harness){for(let i=0;i<50;i++){await wait(40);if(!harness.context.crmSyncBlocked()&&harness.button.textContent==='✓ Synced')return}return}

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
  assert.strictEqual(harness.button.textContent,'✓ Synced');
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
  assert.strictEqual(harness.button.textContent,'✓ Synced');
  for(let i=0;i<10;i++){harness.replay();await wait(10)}
  harness.drop();
  await wait(1800);
  for(let i=0;i<10;i++)harness.replay();
  await wait(200);
  assert.strictEqual(harness.counts.writes,saved);
  assert.strictEqual(harness.context.crmSyncBlocked(),false);
  assert.strictEqual(harness.button.textContent,'✓ Synced');
  assert.ok(JSON.stringify([...harness.docs.values()]).includes('changed on this device'));
  assert.strictEqual(harness.disk.value.deleted.tasks['4'],'2026-12-08T15:00:00.000Z');
 });
 console.log('all cloud sync tests passed');
})().catch(error=>{console.error(error);process.exit(1)});
