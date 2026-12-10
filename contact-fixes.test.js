const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');

function boot(){
 const disk={value:null};
 const document={addEventListener(){},dispatchEvent(){},createElement(){return {}},querySelector(){return null}};
 const context={
  console,URL,URLSearchParams,crypto,TextEncoder,structuredClone,Date,queueMicrotask,
  localStorage:{getItem(){return null},setItem(){},removeItem(){}},
  location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/'},
  document,navigator:{onLine:true},
  CustomEvent:class CustomEvent{constructor(type){this.type=type}},
  crmSyncLogic:logic
 };
 context.window=context;context.globalThis=context;
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('./sync-logic.js','utf8'),context,{filename:'sync-logic.js'});
 vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});
 disk.value=context.seed({version:1,device_id:'test',tables:{},deleted:{}});
 context.read=async()=>context.seed(structuredClone(disk.value));
 context.write=async value=>{disk.value=structuredClone(value);return disk.value};
 return {context,disk};
}

async function test(name,fn){try{await fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

(async()=>{
 await test('editing a Showing Homes buyer keeps the role and does not rebuild onboarding tasks',async()=>{
  const {context,disk}=boot();
  const saved=await context.localApi('/contacts',{method:'POST',body:JSON.stringify({first_name:'Chuck',last_name:'Morton',phone:'850-555-0101',roles:['Buyer'],roles_confirmed:true,source:'Referral',buyer_timeline:'Hot and ready',apply_plan:true})});
  const beforeTasks=await context.localApi('/tasks');
  assert.ok(beforeTasks.length>=6,'a brand-new buyer still gets an onboarding plan');
  await context.localApi(`/opportunities/${(await context.localApi('/opportunities'))[0].id}`,{method:'PUT',body:JSON.stringify({stage:'Showing Homes',status:'active'})});
  const edited=await context.localApi('/contacts/'+saved.id,{method:'PUT',body:JSON.stringify({...saved,phone:'850-555-0199',roles:['Buyer'],roles_confirmed:true,last_contact:'2026-12-09',last_contact_explicit:true})});
  assert.deepStrictEqual(edited.roles,['Buyer']);
  assert.strictEqual(edited.last_contact,'2026-12-09');
  assert.strictEqual(edited.last_contact_explicit,true);
  const afterTasks=await context.localApi('/tasks');
  assert.strictEqual(afterTasks.length,beforeTasks.length);
  disk.value.tables.activities.push({id:99,contact_id:saved.id,type:'Note',occurred_at:'2026-12-10T18:00:00.000Z',created_at:'2026-12-10T18:00:00.000Z'});
  const reread=await context.localApi('/contacts/'+saved.id);
  assert.strictEqual(reread.last_contact,'2026-12-09');
  assert.deepStrictEqual(reread.roles,['Buyer']);
 });

 await test('a legacy role string stays checked in meaning and an empty save cannot wipe it silently',async()=>{
  const {context,disk}=boot();
  disk.value.tables.contacts.push({id:42,first_name:'Ada',last_name:'Lovelace',roles:'buyer',source:'Referral',created_at:'2026-01-01T00:00:00.000Z',updated_at:'2026-01-01T00:00:00.000Z'});
  disk.value.tables.opportunities.push({id:7,contact_id:42,type:'buyer',stage:'Showing Homes',title:'Buyer opportunity',value:0,status:'active',created_at:'2026-01-01T00:00:00.000Z'});
  assert.strictEqual(logic.roleIsSelected('buyer','Buyer'),true);
  const wiped=await context.localApi('/contacts/42',{method:'PUT',body:JSON.stringify({phone:'850-555-0142',roles:[]})});
  assert.deepStrictEqual(wiped.roles,['Buyer']);
  const tasks=await context.localApi('/tasks');
  assert.strictEqual(tasks.filter(task=>Number(task.contact_id)===42&&task.action_plan_id).length,0);
 });

 await test('a past note date is kept and a note left on today can still move Last Contact forward',async()=>{
  const {context}=boot();
  const saved=await context.localApi('/contacts',{method:'POST',body:JSON.stringify({first_name:'Chuck',last_name:'Morton',roles:['Buyer'],roles_confirmed:true,last_contact:'2026-12-10',last_contact_explicit:true})});
  const past=await context.localApi('/activities',{method:'POST',body:JSON.stringify({contact_id:saved.id,type:'Note',subject:'Called yesterday, left a voicemail',body:'Called yesterday, left a voicemail',occurred_at:'2026-12-09',metadata:{explicit_date:true}})});
  assert.strictEqual(past.occurred_at,'2026-12-09');
  let contact=await context.localApi('/contacts/'+saved.id);
  assert.strictEqual(contact.last_contact,'2026-12-09');
  assert.strictEqual(contact.last_contact_explicit,true);
  await context.localApi('/activities',{method:'POST',body:JSON.stringify({contact_id:saved.id,type:'Note',subject:'Talked today',body:'Talked today',occurred_at:'2026-12-10T15:00:00.000Z'})});
  contact=await context.localApi('/contacts/'+saved.id);
  assert.strictEqual(contact.last_contact,'2026-12-10T15:00:00.000Z');
  assert.strictEqual(contact.last_contact_explicit,false);
 });

 await test('checking Buyer on a contact who is still a new lead still creates the onboarding plan',async()=>{
  const {context}=boot();
  const saved=await context.localApi('/contacts',{method:'POST',body:JSON.stringify({first_name:'Nina',last_name:'New',roles:[],roles_confirmed:true,source:'Referral'})});
  await context.localApi('/contacts/'+saved.id,{method:'PUT',body:JSON.stringify({roles:['Buyer'],roles_confirmed:true,buyer_timeline:'Hot and ready'})});
  const tasks=(await context.localApi('/tasks')).filter(task=>Number(task.contact_id)===Number(saved.id));
  const opportunity=(await context.localApi('/opportunities')).find(item=>Number(item.contact_id)===Number(saved.id)&&item.type==='buyer');
  assert.ok(tasks.length>=6);
  assert.strictEqual(opportunity.stage,'New Lead');
 });

 console.log('all contact fix tests passed');
})().catch(error=>{console.error(error);process.exit(1)});
