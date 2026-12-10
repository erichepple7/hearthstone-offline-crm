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

test('row order is not a cloud change and two devices stop rewriting',()=>{
 const ada={id:1,first_name:'Ada',last_name:'Lovelace',roles:['Buyer','Seller'],_modified_at:'2026-12-01T00:00:00.000Z'};
 const grace={id:2,first_name:'Grace',last_name:'Hopper',roles:['Seller','Buyer'],_modified_at:'2026-12-01T00:00:00.000Z'};
 const lin={id:3,first_name:'Lin',last_name:'Wang',_modified_at:'2026-12-01T00:00:00.000Z'};
 const taskA=task({id:7,status:'completed',completed_at:'2026-12-08T12:00:00.000Z',_modified_at:'2026-12-08T12:00:00.000Z'});
 const taskB=task({id:8,title:'Send brochure',contact_id:2});
 const deviceA=state({tables:{contacts:[ada,grace,lin],tasks:[taskA,taskB]},deleted:{tasks:{4:'2026-12-08T15:00:00.000Z'}}});
 const deviceB=state({tables:{contacts:[lin,grace,ada],tasks:[taskB,taskA]},deleted:{}});
 let cloud=null,writes=0,reads=0;
 const clients={A:clone(deviceA),B:clone(deviceB)};
 function push(name){
  reads++;
  const latest=cloud?clone(cloud):{tables:{},deleted:{}};
  const reconciled=merge(clone(clients[name]),latest);
  const payload=logic.cloudPayload(reconciled);
  if(!cloud||logic.needsCloudWrite(payload,cloud)){cloud=JSON.parse(logic.canonicalSerialize(payload));writes++}
  reads++;
  clients[name]=merge(clone(clients[name]),clone(cloud));
  return logic.needsCloudWrite(logic.cloudPayload(clients[name]),cloud);
 }
 let rounds=0;
 while(rounds<8){
  const again=push('A')||push('B');
  rounds++;
  if(!again)break;
 }
 assert.strictEqual(writes,1);
 assert.ok(rounds<8);
 assert.deepStrictEqual(clients.A.tables.contacts.map(item=>item.id).sort(),[1,2,3]);
 assert.deepStrictEqual(clients.B.tables.contacts.map(item=>item.id).sort(),[1,2,3]);
 assert.strictEqual(clients.A.tables.tasks.find(item=>item.id===7).status,'completed');
 assert.strictEqual(clients.B.tables.tasks.find(item=>item.id===7).status,'completed');
 assert.strictEqual(clients.B.deleted.tasks['4'],'2026-12-08T15:00:00.000Z');
 assert.ok(!clients.B.tables.tasks.some(item=>String(item.id)==='4'));
 clients.B.tables.contacts.find(item=>item.id===1).first_name='Adel';
 clients.B.tables.contacts.find(item=>item.id===1)._modified_at='2026-12-08T18:00:00.000Z';
 const before=writes;
 push('B');
 push('A');
 push('B');
 push('A');
 assert.strictEqual(writes,before+1);
 assert.strictEqual(clients.A.tables.contacts.find(item=>item.id===1).first_name,'Adel');
 assert.ok(reads<20);
});

test('a stale open copy still does not revive a deleted task when row order differs',()=>{
 const deletedAt='2026-12-08T15:00:00.000Z';
 const local=state({tables:{contacts:[{id:2,first_name:'Grace',_modified_at:'2026-12-01T00:00:00.000Z'},{id:1,first_name:'Ada',_modified_at:'2026-12-01T00:00:00.000Z'}],tasks:[]},deleted:{tasks:{7:deletedAt}}});
 const remote=state({tables:{contacts:[{id:1,first_name:'Ada',_modified_at:'2026-12-01T00:00:00.000Z'},{id:2,first_name:'Grace',_modified_at:'2026-12-01T00:00:00.000Z'}],tasks:[task({id:7,_modified_at:'2026-12-08T16:00:00.000Z'})]}});
 const merged=merge(clone(local),clone(remote));
 assert.deepStrictEqual(merged.tables.tasks,[]);
 assert.strictEqual(logic.needsCloudWrite(merged,merge(clone(remote),clone(merged))),false);
});

test('quota errors pause and rejected requests do not retry immediately',()=>{
 const quota=logic.cloudErrorPolicy({code:'resource-exhausted',message:'Quota exceeded.'},1);
 assert.strictEqual(quota.kind,'quota');
 assert.strictEqual(quota.label,'Cloud limit reached — saved here');
 assert.ok(quota.retryMs>=2*60*1000);
 assert.strictEqual(quota.stopListeners,true);
 const later=logic.cloudErrorPolicy({status:429,message:'Resource exhausted'},4);
 assert.ok(later.retryMs>quota.retryMs);
 const rejected=logic.cloudErrorPolicy({code:'invalid-argument',status:400,message:'Bad Request'},1);
 assert.strictEqual(rejected.kind,'rejected');
 assert.strictEqual(rejected.label,'Cloud rejected sync — saved here');
 assert.ok(rejected.retryMs>=10*60*1000);
 assert.strictEqual(rejected.stopListeners,true);
 const tooBig=logic.cloudErrorPolicy({tooBig:true,message:'The CRM database is too large to save as one cloud document.'},1);
 assert.strictEqual(tooBig.kind,'rejected');
 const transient=logic.cloudErrorPolicy({code:'unavailable',message:'offline'},1);
 assert.strictEqual(transient.kind,'transient');
 assert.ok(transient.retryMs>=5000);
});

test('cloud hash ignores seed defaults, timestamps, and field order',()=>{
 const plain=state({tables:{contacts:[{id:1,first_name:'Ada',roles:['Seller','Buyer'],last_contact:'2026-12-06',_modified_at:'2026-12-01T00:00:00.000Z'}],tasks:[task({id:7,listing_address:'12 Oak'})],transaction_checklist:[{id:3,transaction_id:1,title:'Inspection',due_date:'2026-12-15',status:'open',_modified_at:'2026-12-01T00:00:00.000Z'}]}});
 const noisy=state({tables:{contacts:[{id:1,first_name:'Ada',roles:['Buyer','Seller'],last_contact:'2026-12-06',updated_at:'2026-12-09T00:00:00.000Z',_modified_at:'2026-12-09T01:00:00.000Z'}],tasks:[task({id:7,listing_address:'12 Oak',priority:'Medium',reminder_minutes:0,completed_at:null,reminder_sent_at:null,updated_at:'2026-12-09T02:00:00.000Z'})],transaction_checklist:[{id:3,transaction_id:1,title:'Inspection',due_date:'2026-12-15',status:'open',updated_at:'2026-12-09T03:00:00.000Z',_modified_at:'2026-12-09T04:00:00.000Z'}]}});
 assert.strictEqual(logic.sameCloudState(plain,noisy),true);
 const edited=state({tables:{contacts:[{id:1,first_name:'Ada',last_contact:'2026-12-08',roles:['Buyer','Seller']}]}});
 assert.strictEqual(logic.sameCloudState(plain,edited),false);
});

test('stored fields survive the cloud payload and a newer updated_at wins',()=>{
 const randy=state({tables:{contacts:[{id:9,first_name:'Randy',last_name:'Phillips',last_contact:'2026-12-06',updated_at:'2026-12-06T12:00:00.000Z'}],tasks:[task({id:4,listing_address:'18 Pine Street'})]}});
 const payload=logic.cloudPayload(randy);
 assert.strictEqual(payload.tables.contacts[0].last_contact,'2026-12-06');
 assert.strictEqual(payload.tables.contacts[0].updated_at,'2026-12-06T12:00:00.000Z');
 assert.strictEqual(payload.tables.tasks[0].listing_address,'18 Pine Street');
 const round=logic.assembleCloudState(logic.splitCloudState(payload));
 assert.strictEqual(round.tables.contacts[0].last_contact,'2026-12-06');
 assert.strictEqual(round.tables.contacts[0].updated_at,'2026-12-06T12:00:00.000Z');
 assert.strictEqual(round.tables.tasks[0].listing_address,'18 Pine Street');
 const deviceA=state({tables:{contacts:[{id:9,first_name:'Randy',last_name:'Phillips',last_contact:'2026-12-01',notes:'Old',updated_at:'2026-12-01T00:00:00.000Z'}]}});
 const deviceB=state({tables:{contacts:[{id:9,first_name:'Randy',last_name:'Phillips',last_contact:'2026-12-06',notes:'Called',updated_at:'2026-12-08T00:00:00.000Z'}]}});
 const uploaded=logic.assembleCloudState(logic.splitCloudState(logic.cloudPayload(deviceB)));
 const merged=merge(clone(deviceA),uploaded);
 assert.strictEqual(merged.tables.contacts[0].last_contact,'2026-12-06');
 assert.strictEqual(merged.tables.contacts[0].notes,'Called');
 assert.strictEqual(merged.tables.contacts[0].updated_at,'2026-12-08T00:00:00.000Z');
 const seededLocal=state({tables:{contacts:[{id:9,first_name:'Matt',notes:'Local note',last_contact:'2026-12-06T15:00:00.000Z',updated_at:'2026-12-01T00:00:00.000Z',_modified_at:'2026-12-01T00:00:00.000Z'}]}});
 const cloudRow=state({tables:{contacts:[{id:9,first_name:'Matt',notes:'Cloud note',last_contact:'2026-12-01T00:00:00.000Z',updated_at:'2026-12-08T00:00:00.000Z',_modified_at:'2026-12-08T00:00:00.000Z'}]}});
 const kept=merge(clone(seededLocal),logic.assembleCloudState(logic.splitCloudState(logic.cloudPayload(cloudRow))));
 assert.strictEqual(kept.tables.contacts[0].notes,'Cloud note');
 assert.strictEqual(kept.tables.contacts[0].last_contact,'2026-12-06T15:00:00.000Z');
 assert.strictEqual(kept.tables.contacts[0].updated_at,'2026-12-08T00:00:00.000Z');
});

test('a hash report matches only when every part is the same',()=>{
 const local=state({tables:{contacts:[{id:1,first_name:'Ada',last_contact:'2026-12-06'}],tasks:[task({id:7,title:'Call'})]}});
 const hashes=Object.fromEntries(logic.splitCloudState(logic.cloudPayload(local)).map(piece=>[piece.id,piece.hash]));
 const same=logic.hashReport(local,hashes);
 assert.strictEqual(same.matches,true);
 assert.strictEqual(same.matches,same.parts.every(row=>row.same));
 const contacts=same.parts.find(row=>row.id.startsWith('t_contacts'));
 hashes[contacts.id]='5263a16b250af063b7de716d';
 const differ=logic.hashReport(local,hashes);
 assert.strictEqual(differ.matches,false);
 assert.strictEqual(differ.matches,differ.parts.every(row=>row.same));
 assert.ok(differ.parts.some(row=>row.id.startsWith('t_contacts')&&row.same===false&&row.cloud==='5263a16b250af063b7de716d'));
});

test('manifest chunk hashes match the payload that was stored and show a field that differs',()=>{
 const saved=state({tables:{tasks:[task({id:7,title:'Call',priority:'Medium'})]}});
 const payload=logic.cloudPayload(saved);
 const manifest=Object.fromEntries(logic.splitCloudState(payload).map(piece=>[piece.id,piece.hash]));
 assert.strictEqual(logic.manifestChunkDiff(saved,manifest).matches,true);
 const changed=state({tables:{tasks:[task({id:7,title:'Call',priority:'High'})]}});
 const diff=logic.manifestChunkDiff(changed,manifest);
 assert.strictEqual(diff.matches,false);
 assert.ok(diff.rows.some(row=>!row.same&&row.local&&row.cloud&&row.local!==row.cloud));
});

test('idle cloud reads pause only when nothing changed, and listen retries back off',()=>{
 let entries=[];
 for(let i=0;i<300;i++){const step=logic.idleReadBudget(entries,1,i*1000);entries=step.entries;assert.strictEqual(step.tripped,false)}
 assert.strictEqual(logic.idleReadBudget(entries,1,300*1000).tripped,true);
 assert.strictEqual(logic.idleReadBudget(entries,1,300*1000+10*60*1000).tripped,false);
 assert.strictEqual(logic.idleReadBudget([],1,0).tripped,false);
 assert.strictEqual(logic.listenRetryDelay(1),2000);
 assert.strictEqual(logic.listenRetryDelay(2),4000);
 assert.ok(logic.listenRetryDelay(3)>logic.listenRetryDelay(2));
 assert.ok(logic.listenRetryDelay(12)<=60000);
});

test('only repeated writes of the same cloud content count as a loop',()=>{
 let log=[];
 for(let i=1;i<=3;i++){const step=logic.repeatedContentWrites(log,'same',i*1000);log=step.entries;assert.strictEqual(step.tripped,false)}
 assert.strictEqual(logic.repeatedContentWrites(log,'same',4000).tripped,true);
 let edits=[];
 for(let i=1;i<=6;i++){const step=logic.repeatedContentWrites(edits,'edit-'+i,i*1000);edits=step.entries;assert.strictEqual(step.tripped,false)}
});

test('automatic sync attempts trip a circuit breaker before they can drain a day of quota',()=>{
 let budget={stamps:[]};
 for(let i=0;i<30;i++)budget=logic.automaticSyncBudget(budget.stamps,1_000_000+i*1000);
 assert.strictEqual(budget.tripped,false);
 budget=logic.automaticSyncBudget(budget.stamps,1_000_000+31*1000);
 assert.strictEqual(budget.tripped,true);
 const later=logic.automaticSyncBudget(budget.stamps,1_000_000+120*1000);
 assert.strictEqual(later.tripped,false);
});

test('firestore use resets with the Pacific quota day and keeps the session',()=>{
 let usage=logic.addFirestoreUse(null,'reads',4,'2026-12-08');
 usage=logic.addFirestoreUse(usage,'writes',2,'2026-12-08');
 assert.strictEqual(usage.reads,4);
 assert.strictEqual(usage.writes,2);
 assert.strictEqual(usage.session.reads,4);
 usage=logic.addFirestoreUse(usage,'reads',1,'2026-12-09');
 assert.strictEqual(usage.reads,1);
 assert.strictEqual(usage.writes,0);
 assert.strictEqual(usage.session.reads,5);
 assert.strictEqual(usage.session.writes,2);
});

test('an oversized cloud document is refused before it is written',()=>{
 const payload={tables:{contacts:[{id:1,notes:'x'.repeat(logic.FIRESTORE_SAFE_BYTES)}]}};
 assert.strictEqual(logic.cloudPayloadTooLarge(payload),true);
 assert.strictEqual(logic.cloudPayloadTooLarge({tables:{contacts:[{id:1,notes:'ok'}]}}),false);
});

test('public listing field order matches when the values match',()=>{
 const value={id:1,address:'12 Oak',mls:'',public_photo_files:[{key:'1-9',id:'9',filename:'a.jpg',mime_type:'image/jpeg',chunks:2,updated_at:'t'}]};
 const firestoreOrder={address:'12 Oak',id:1,mls:'',public_photo_files:[{chunks:2,filename:'a.jpg',id:'9',key:'1-9',mime_type:'image/jpeg',updated_at:'t'}]};
 assert.notStrictEqual(JSON.stringify(value),JSON.stringify(firestoreOrder));
 assert.strictEqual(logic.canonicalSerialize(value),logic.canonicalSerialize(firestoreOrder));
});

test('a database larger than one cloud document splits, round-trips, and an edit touches one part',()=>{
 const contacts=[];
 for(let id=1;id<=1600;id++)contacts.push({id,first_name:'Client'+id,notes:'n'.repeat(800),_modified_at:'2026-12-01T00:00:00.000Z'});
 const payload=logic.cloudPayload(state({tables:{contacts}}));
 assert.strictEqual(logic.cloudPayloadTooLarge(payload),true);
 const pieces=logic.splitCloudState(payload);
 assert.ok(pieces.length>1);
 for(const piece of pieces)assert.strictEqual(logic.cloudPayloadTooLarge({body:piece.body}),false);
 const assembled=logic.assembleCloudState(pieces);
 assert.strictEqual(logic.needsCloudWrite(payload,assembled),false);
 assert.strictEqual(assembled.tables.contacts.length,1600);
 const edited=logic.cloudPayload(JSON.parse(JSON.stringify(payload)));
 edited.tables.contacts.find(item=>item.id===1).notes='changed';
 const next=logic.splitCloudState(edited);
 const before=new Map(pieces.map(piece=>[piece.id,piece.hash]));
 const changed=next.filter(piece=>before.get(piece.id)!==piece.hash);
 assert.strictEqual(changed.length,1);
 assert.strictEqual(logic.assembleCloudState(next).tables.contacts.find(item=>item.id===1).notes,'changed');
});

test('row order does not change cloud part hashes',()=>{
 const ada={id:1,first_name:'Ada',_modified_at:'2026-12-01T00:00:00.000Z'};
 const grace={id:2,first_name:'Grace',_modified_at:'2026-12-01T00:00:00.000Z'};
 const left=logic.splitCloudState(logic.cloudPayload(state({tables:{contacts:[ada,grace]},deleted:{tasks:{4:'2026-12-08T15:00:00.000Z'}}})));
 const right=logic.splitCloudState(logic.cloudPayload(state({tables:{contacts:[grace,ada]},deleted:{tasks:{4:'2026-12-08T15:00:00.000Z'}}})));
 assert.deepStrictEqual(left.map(piece=>[piece.id,piece.hash]),right.map(piece=>[piece.id,piece.hash]));
 const assembled=logic.assembleCloudState(left);
 assert.strictEqual(assembled.deleted.tasks['4'],'2026-12-08T15:00:00.000Z');
 assert.deepStrictEqual(assembled.tables.contacts.map(item=>item.id),[1,2]);
});

test('one oversized record is stored in pieces and comes back whole',()=>{
 const payload=logic.cloudPayload(state({tables:{contacts:[{id:1,first_name:'Ada',notes:'x'.repeat(800000),_modified_at:'2026-12-01T00:00:00.000Z'}]}}));
 const pieces=logic.splitCloudState(payload);
 assert.ok(pieces.length>1);
 for(const piece of pieces)assert.strictEqual(logic.cloudPayloadTooLarge({body:piece.body}),false);
 const assembled=logic.assembleCloudState(pieces);
 assert.strictEqual(assembled.tables.contacts[0].notes.length,800000);
 assert.strictEqual(logic.needsCloudWrite(payload,assembled),false);
});

test('contact roles survive every stored shape and checkbox matching',()=>{
 const buyer=role=>logic.roleIsSelected(role,'Buyer');
 assert.strictEqual(buyer(['Buyer']),true);
 assert.strictEqual(buyer(['Seller','Buyer']),true);
 assert.strictEqual(buyer('Buyer'),true);
 assert.strictEqual(buyer('buyer, seller'),true);
 assert.strictEqual(buyer({0:'Buyer',1:'Seller'}),true);
 assert.strictEqual(buyer({Buyer:true,Seller:false}),true);
 assert.strictEqual(logic.roleIsSelected(null,'Buyer',{is_buyer:true,role:'Seller'}),true);
 assert.strictEqual(logic.roleIsSelected(['Seller'],'Buyer'),false);
 // The edit form used to join role arrays into a string before asking
 // Array.isArray, so an existing Buyer was rendered unchecked.
 const stored=['Buyer'];
 const rendered=Array.isArray(stored)?stored.join('\n'):stored;
 assert.strictEqual(Array.isArray(rendered)?rendered.includes('Buyer'):false,false);
 assert.strictEqual(logic.roleIsSelected(stored,'Buyer'),true);
 assert.strictEqual(logic.contactRoleKey({roles:['Seller','Buyer']}),logic.contactRoleKey({roles:'buyer, Seller'}));
 assert.notStrictEqual(logic.contactRoleKey({roles:['Buyer']}),logic.contactRoleKey({roles:[]}));
});

test('buyer onboarding is not created again once a contact already has it or has left New Lead',()=>{
 const plan={id:5,source:'Buyer',steps:[{day:0,title:'Call to confirm goals and availability'}]};
 const plans=[{id:5,source:'Buyer',timeline:'hot'}];
 const chuck={id:9,roles:['Buyer'],behavior_plan_id:5,behavior_plan_started_at:'2026-11-01T00:00:00.000Z'};
 assert.strictEqual(logic.onboardingAlreadySatisfied(chuck,plan,{opportunities:[{id:1,contact_id:9,type:'buyer',stage:'Showing Homes'}],tasks:[],actionPlans:plans}),true);
 assert.strictEqual(logic.onboardingAlreadySatisfied({id:9,roles:['Buyer']},plan,{opportunities:[{id:1,contact_id:9,type:'buyer',stage:'New Lead'}],tasks:[{id:3,contact_id:9,action_plan_id:5,title:'Call to confirm goals and availability',status:'completed'}],actionPlans:plans}),true);
 assert.strictEqual(logic.onboardingAlreadySatisfied({id:9,roles:['Buyer']},plan,{opportunities:[{id:1,contact_id:9,type:'buyer',stage:'New Lead'}],tasks:[],actionPlans:plans}),false);
 assert.strictEqual(logic.onboardingAlreadySatisfied({id:2,roles:['Seller']},plan,{opportunities:[],tasks:[],actionPlans:plans}),false);
 assert.strictEqual(logic.onboardingAlreadySatisfied({id:4,source:'Referral'},{id:8,source:'Referral',steps:[]},{opportunities:[],tasks:[],actionPlans:[]}),false);
});

test('an explicit past Last Contact is kept, and a dated note can set it',()=>{
 const today='2026-12-10T15:00:00.000Z';
 const yesterday='2026-12-09';
 assert.deepStrictEqual(logic.resolveSavedLastContact({last_contact:today},yesterday,{explicit:true}),{last_contact:yesterday,last_contact_explicit:true});
 assert.deepStrictEqual(logic.resolveSavedLastContact({last_contact:yesterday,last_contact_explicit:true},yesterday,{explicit:true}),{omit:true});
 assert.deepStrictEqual(logic.resolveSavedLastContact({last_contact:'2026-12-01T00:00:00.000Z'},today,{explicit:false}),{last_contact:today,last_contact_explicit:false});
 assert.deepStrictEqual(logic.resolveSavedLastContact({last_contact:today},'',{explicit:true}),{omit:true});
 const backdated=logic.resolveActivityLastContact({last_contact:today,last_contact_explicit:false},yesterday,{explicit:true});
 assert.strictEqual(backdated.last_contact,yesterday);
 assert.strictEqual(backdated.last_contact_explicit,true);
 const bumped=logic.resolveActivityLastContact({last_contact:yesterday,last_contact_explicit:true},today,{explicit:false});
 assert.strictEqual(bumped.last_contact,today);
 assert.strictEqual(bumped.last_contact_explicit,false);
 const olderNote=logic.resolveActivityLastContact({last_contact:today},'2026-12-01',{explicit:false});
 assert.strictEqual(olderNote.last_contact,today);
 assert.strictEqual(olderNote.changed,false);
 assert.strictEqual(logic.shouldAdvanceLastContact({last_contact:yesterday,last_contact_explicit:true},today),false);
 assert.strictEqual(logic.shouldAdvanceLastContact({last_contact:'2026-12-01'},today),true);
 assert.strictEqual(logic.shouldAdvanceLastContact({last_contact:''},today),true);
 const explicitEdit={id:9,first_name:'Chuck',last_contact:yesterday,last_contact_explicit:true,updated_at:'2026-12-10T18:00:00.000Z',_modified_at:'2026-12-10T18:00:00.000Z'};
 const automaticToday={id:9,first_name:'Chuck',last_contact:today,updated_at:'2026-12-10T12:00:00.000Z',_modified_at:'2026-12-10T12:00:00.000Z'};
 const kept=merge(state({tables:{contacts:[automaticToday]}}),state({tables:{contacts:[explicitEdit]}}));
 assert.strictEqual(kept.tables.contacts[0].last_contact,yesterday);
 assert.strictEqual(kept.tables.contacts[0].last_contact_explicit,true);
});

console.log('all sync tests passed');
