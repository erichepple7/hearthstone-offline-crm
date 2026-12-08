const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');

const tableNames=['contacts','opportunities','listings','transactions','tasks','activities','action_plans','communication_drafts','marketing_items','transaction_checklist','transaction_documents','contact_documents','listing_documents','task_documents','general_documents','milestone_reminders','notifications','assistant_learning'];
function canonicalTransactionStatus(value){const status=String(value||'Under Contract').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');if(['cancel','canceled','cancelled','withdrawn'].includes(status))return 'Cancelled';if(['close','closed','sold','complete','completed'].includes(status))return 'Closed';if(status==='contingent')return 'Contingent';if(status==='delayed')return 'Delayed';return 'Under Contract'}
const merge=(current,incoming)=>logic.mergeCrm(current,incoming,{tableNames,canonicalTransactionStatus});
const clone=value=>JSON.parse(JSON.stringify(value));
function state(partial){return {version:1,device_id:'device',tables:Object.fromEntries(tableNames.map(name=>[name,[]])),deleted:{},...partial,tables:{...Object.fromEntries(tableNames.map(name=>[name,[]])),...partial.tables}}}
function task(fields){return {id:1,title:'Call client',contact_id:5,status:'open',due_at:'2026-12-08T09:00',created_at:'2026-12-01T09:00:00.000Z',_modified_at:'2026-12-01T09:00:00.000Z',...fields}}

function test(name,fn){try{fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

test('key order does not count as a cloud change',()=>{
 const local={b:1,a:{d:2,c:3},list:[{z:1,y:2}]};
 const remote={a:{c:3,d:2},list:[{y:2,z:1}],b:1};
 assert.notStrictEqual(JSON.stringify(local),JSON.stringify(remote));
 assert.strictEqual(logic.needsCloudWrite(local,remote),false);
});

test('a cloud round trip stops after one write',()=>{
 const local=state({tables:{contacts:[{id:1,first_name:'Ada',last_name:'Lovelace',_modified_at:'2026-12-01T00:00:00.000Z'}],tasks:[task({id:7,title:'Send contract'})],deals:[]},deleted:{tasks:{99:'2026-12-02T00:00:00.000Z'}}});
 let remote=null,writes=0;
 const echo=value=>JSON.parse(logic.canonicalSerialize(value));
 function publish(source){
  const safe=logic.cloudPayload(source);
  if(!remote||logic.needsCloudWrite(safe,remote)){remote=echo(safe);writes++}
  return merge(clone(source),clone(remote));
 }
 let current=publish(local);
 current=publish(current);
 current=publish(current);
 assert.strictEqual(writes,1);
 assert.strictEqual(current.tables.contacts.length,1);
 assert.strictEqual(current.tables.tasks.length,1);
});

test('a newer stale copy does not resurrect a deleted task',()=>{
 const deletedAt='2026-12-08T15:00:00.000Z';
 const local=state({tables:{tasks:[]},deleted:{tasks:{7:deletedAt}}});
 const stale=state({tables:{tasks:[task({id:7,_modified_at:'2026-12-08T16:00:00.000Z',updated_at:'2026-12-08T16:00:00.000Z'})]},deleted:{}});
 const merged=merge(clone(local),clone(stale));
 assert.deepStrictEqual(merged.tables.tasks,[]);
 assert.strictEqual(merged.deleted.tasks['7'],deletedAt);
 const again=merge(clone(stale),clone(merged));
 assert.deepStrictEqual(again.tables.tasks,[]);
});

test('string and number ids share one tombstone',()=>{
 const local=state({tables:{tasks:[task({id:'7'})]},deleted:{}});
 const remote=state({tables:{tasks:[]},deleted:{tasks:{7:'2026-12-08T15:00:00.000Z'}}});
 assert.deepStrictEqual(merge(local,remote).tables.tasks,[]);
});

test('a completed task stays completed when a stale device touched it later',()=>{
 const completed=task({id:7,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z'});
 const open=task({id:7,status:'open',notes:'touched while offline',_modified_at:'2026-12-08T18:00:00.000Z'});
 const merged=merge(state({tables:{tasks:[completed]}}),state({tables:{tasks:[open]}}));
 assert.strictEqual(merged.tables.tasks.length,1);
 assert.strictEqual(merged.tables.tasks[0].status,'completed');
 assert.strictEqual(merged.tables.tasks[0].completed_at,'2026-12-08T12:00:00.000Z');
 const replay=merge(state({tables:{tasks:[open]}}),merged);
 assert.strictEqual(replay.tables.tasks[0].status,'completed');
});

test('an older duplicate id is closed by a completion and stays closed',()=>{
 const completed=task({id:7,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z'});
 const duplicate=task({id:8,status:'open',created_at:'2026-12-07T09:00:00.000Z',_modified_at:'2026-12-07T09:00:00.000Z'});
 const merged=merge(state({tables:{tasks:[completed]}}),state({tables:{tasks:[duplicate]}}));
 assert.strictEqual(merged.tables.tasks.find(item=>item.id===8).status,'completed');
 const stale=merge(state({tables:{tasks:[duplicate]}}),merged);
 assert.strictEqual(stale.tables.tasks.find(item=>item.id===8).status,'completed');
});

test('a task created after a deletion is kept and the deleted one stays gone',()=>{
 const removed=task({id:7,created_at:'2026-12-01T09:00:00.000Z'});
 const local=state({tables:{tasks:[]},deleted:{tasks:{7:'2026-12-08T15:00:00.000Z'}}});
 logic.rememberTaskDeletion(local,removed);
 const fresh=task({id:9,created_at:'2026-12-08T16:00:00.000Z',_modified_at:'2026-12-08T16:00:00.000Z'});
 const merged=merge(local,state({tables:{tasks:[removed,fresh]}}));
 assert.deepStrictEqual(merged.tables.tasks.map(item=>item.id),[9]);
 const replay=merge(state({tables:{tasks:[removed,fresh]}}),merged);
 assert.deepStrictEqual(replay.tables.tasks.map(item=>item.id),[9]);
});

test('unrelated contacts, deals, and tasks are kept',()=>{
 const local=state({tables:{contacts:[{id:1,first_name:'Ada',_modified_at:'2026-12-01T00:00:00.000Z'}],transactions:[{id:3,property:'12 Oak',status:'Under Contract',_modified_at:'2026-12-02T00:00:00.000Z'}],tasks:[task({id:4,title:'Different task',contact_id:9})]}});
 const remote=state({tables:{contacts:[{id:2,first_name:'Grace',_modified_at:'2026-12-03T00:00:00.000Z'}],listings:[{id:5,address:'9 Pine',_modified_at:'2026-12-03T00:00:00.000Z'}]}});
 const merged=merge(clone(local),clone(remote));
 assert.deepStrictEqual(merged.tables.contacts.map(item=>item.id).sort(),[1,2]);
 assert.strictEqual(merged.tables.transactions[0].property,'12 Oak');
 assert.strictEqual(merged.tables.listings[0].address,'9 Pine');
 assert.strictEqual(merged.tables.tasks[0].title,'Different task');
});

test('the newer field edit wins and local document bytes are kept',()=>{
 const local=state({tables:{contacts:[{id:1,first_name:'Ada',notes:'local',_modified_at:'2026-12-08T10:00:00.000Z'}],contact_documents:[{id:4,cloud_file_id:'file',data:'local-bytes',_modified_at:'2026-12-01T00:00:00.000Z'}]}});
 const remote=state({tables:{contacts:[{id:1,first_name:'Adele',notes:'cloud',_modified_at:'2026-12-08T11:00:00.000Z'}],contact_documents:[{id:4,cloud_file_id:'file',_modified_at:'2026-12-02T00:00:00.000Z'}]}});
 const merged=merge(clone(local),clone(remote));
 assert.strictEqual(merged.tables.contacts[0].first_name,'Adele');
 assert.strictEqual(merged.tables.contact_documents[0].data,'local-bytes');
 const payload=logic.cloudPayload(merged);
 assert.strictEqual(payload.tables.contact_documents[0].data,undefined);
 assert.strictEqual(payload.device_id,undefined);
});

test('a closed transaction is not reopened by an older active copy',()=>{
 const local=state({tables:{transactions:[{id:3,property:'12 Oak',status:'Closed',status_finalized_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z'}]}});
 const remote=state({tables:{transactions:[{id:3,property:'12 Oak',status:'Under Contract',price:10,_modified_at:'2026-12-08T13:00:00.000Z'}]}});
 const merged=merge(clone(local),clone(remote));
 assert.strictEqual(merged.tables.transactions[0].status,'Closed');
 assert.strictEqual(merged.tables.transactions[0].price,10);
});

test('merge does not change the incoming snapshot',()=>{
 const incoming=state({tables:{tasks:[task({id:7,status:'open',_modified_at:'2026-12-08T18:00:00.000Z'})]}});
 const before=clone(incoming);
 merge(state({tables:{tasks:[task({id:7,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z'})]}}),incoming);
 assert.strictEqual(incoming.tables.tasks[0].status,before.tables.tasks[0].status);
});

const context={console,URL,URLSearchParams,crypto,structuredClone,setTimeout,clearTimeout,localStorage:{getItem(){return null},setItem(){},removeItem(){}},location:{search:'',protocol:'http:',hostname:'localhost'},document:{addEventListener(){},dispatchEvent(){}},indexedDB:{},navigator:{onLine:true},CustomEvent:class CustomEvent{}};
context.window=context;context.globalThis=context;context.crmSyncLogic=logic;
vm.createContext(context);
vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});

test('deleting a task keeps an identity tombstone for stale duplicates',()=>{
 const db=state({tables:{tasks:[task({id:7})]}});
 const key=logic.taskIdentityKey(db.tables.tasks[0]);
 context.remove(db,'tasks',7);
 assert.strictEqual(db.tables.tasks.length,0);
 assert.ok(db.deleted.tasks['7']);
 assert.ok(db.task_deletions[key]);
 const duplicate=task({id:8,created_at:'2026-12-01T09:00:00.000Z'});
 const merged=context.merge(db,state({tables:{tasks:[duplicate]}}));
 assert.deepStrictEqual(merged.tables.tasks,[]);
});

test('seed does not recreate a deleted buyer opportunity',()=>{
 const saved=state({tables:{contacts:[{id:1,first_name:'Ada',roles:['Buyer'],created_at:'2026-01-01T00:00:00.000Z'}],opportunities:[]},deleted:{opportunities:{}}});
 const id=context.contactOpportunityId(1,'buyer');
 saved.deleted.opportunities[String(id)]='2026-12-08T00:00:00.000Z';
 const seeded=context.seed(clone(saved));
 assert.ok(!seeded.tables.opportunities.some(item=>String(item.id)===String(id)));
 const created=context.seed(state({tables:{contacts:[{id:1,first_name:'Ada',roles:['Buyer'],created_at:'2026-01-01T00:00:00.000Z'}]}}));
 assert.ok(created.tables.opportunities.some(item=>String(item.id)===String(id)));
});

test('the app merge is the shared merge',()=>{
 const merged=context.merge(state({tables:{tasks:[]},deleted:{tasks:{7:'2026-12-08T15:00:00.000Z'}}}),state({tables:{tasks:[task({id:7,_modified_at:'2026-12-08T16:00:00.000Z'})]}}));
 assert.deepStrictEqual(merged.tables.tasks,[]);
});

test('reading the same saved database does not invent a new cloud change',()=>{
 const saved=state({tables:{
  contacts:[{id:1,first_name:'Ada',last_name:'Lovelace',roles:['Buyer'],source:'Referral',created_at:'2026-01-01T00:00:00.000Z',_modified_at:'2026-01-01T00:00:00.000Z'}],
  tasks:[task({id:7,status:'completed',completed_at:'2026-12-08T12:00:00.000Z'})],
  transactions:[{id:3,property:'12 Oak',status:'Closed',_modified_at:'2026-12-01T00:00:00.000Z'}]
 }});
 const first=context.seed(clone(saved));
 const second=context.seed(clone(first));
 assert.strictEqual(logic.needsCloudWrite(first,second),false);
});

console.log('all sync tests passed');
