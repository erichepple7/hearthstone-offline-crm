const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');

const evening=new Date('2026-12-10T01:03:00.000Z');

function test(name,fn){try{fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

test('7:03pm Central on Dec 9 is still Dec 9 in Chicago',()=>{
 assert.strictEqual(logic.chicagoDay(evening),'2026-12-09');
});

test('timed tasks due earlier today are overdue and later today stays today',()=>{
 assert.strictEqual(logic.taskTiming('2026-12-09T09:00',evening),'overdue');
 assert.strictEqual(logic.taskTiming('2026-12-09T21:00',evening),'today');
 assert.strictEqual(logic.taskTiming('2026-12-08T14:00',evening),'overdue');
 assert.strictEqual(logic.taskTiming('2026-12-10T09:00',evening),'upcoming');
});

test('a date with no time is due for the whole Chicago day',()=>{
 assert.strictEqual(logic.taskTiming('2026-12-09',evening),'today');
 assert.strictEqual(logic.taskTiming('2026-12-08',evening),'overdue');
 assert.strictEqual(logic.taskTiming('',evening),'undated');
 assert.strictEqual(logic.taskTiming(null,evening),'undated');
});

test('an absolute timestamp uses the Chicago clock, not the UTC date prefix',()=>{
 assert.strictEqual(logic.taskTiming('2026-12-10T02:00:00.000Z',evening),'today');
 assert.strictEqual(logic.dueDay('2026-12-10T02:00:00.000Z'),'2026-12-09');
 assert.strictEqual(logic.taskTiming('2026-12-09T15:00:00.000Z',evening),'overdue');
});

test('daylight saving still treats a naive time as Chicago wall time',()=>{
 const summerEvening=new Date('2026-07-10T00:03:00.000Z');
 assert.strictEqual(logic.chicagoDay(summerEvening),'2026-07-09');
 assert.strictEqual(logic.taskTiming('2026-07-09T18:00',summerEvening),'overdue');
 assert.strictEqual(logic.taskTiming('2026-07-09T20:00',summerEvening),'today');
});

function source(extra){
 return {tables:{contacts:[{id:1,first_name:'Michelle',last_name:'Raymond'},{id:2,first_name:'Kevin',last_name:'Kleinert'}],transactions:[],tasks:[],...extra.tables},deleted:extra.deleted||{},task_deletions:extra.task_deletions||{}};
}

test('open tasks on a live contact are the only ones that count',()=>{
 const data=source({tables:{tasks:[
  {id:1,contact_id:1,title:'Share market update',status:'open',due_at:'2026-11-29T09:00'},
  {id:2,contact_id:2,title:'Send guide',status:'open',due_at:'2026-12-09T21:00'},
  {id:3,contact_id:1,title:'Already done',status:'completed',due_at:'2026-12-01T09:00'},
  {id:4,contact_id:1,title:'No time',status:'open',due_at:''},
  {id:5,contact_id:99,title:'Missing contact',status:'open',due_at:'2026-12-01T09:00'},
  {id:6,contact_id:null,title:'Unassigned',status:'open',due_at:'2026-12-01T09:00'},
  {id:7,contact_id:1,title:'Calendar copy',status:'open',due_at:'2026-12-01T09:00',_calendar:true},
  {id:8,contact_id:1,title:'Tombstoned',status:'open',due_at:'2026-12-02T09:00'}
 ]},deleted:{tasks:{8:'2026-12-09T12:00:00.000Z'}}});
 const buckets=logic.bucketTasks(logic.actionableTasks(data,evening),evening);
 assert.deepStrictEqual(buckets.overdue.map(task=>task.id),[1]);
 assert.deepStrictEqual(buckets.today.map(task=>task.id),[2]);
 assert.deepStrictEqual(buckets.upcoming.map(task=>task.id),[]);
});

test('duplicate automatic tasks count once, and a later copy does not leave the old one overdue',()=>{
 const data=source({tables:{tasks:[
  {id:1,contact_id:1,title:'Check in',status:'open',due_at:'2026-12-02T09:00',action_plan_id:4},
  {id:2,contact_id:1,title:'Check in',status:'open',due_at:'2026-12-20T09:00',action_plan_id:4},
  {id:3,contact_id:1,title:'Manual note',status:'open',due_at:'2026-12-03T09:00'}
 ]}});
 const buckets=logic.bucketTasks(logic.actionableTasks(data,evening),evening);
 assert.deepStrictEqual(buckets.overdue.map(task=>task.id),[3]);
 assert.deepStrictEqual(buckets.upcoming.map(task=>task.id),[2]);
});

test('an identity tombstone keeps a recreated copy of a deleted task from coming back',()=>{
 const task={id:11,contact_id:1,title:'Old step',status:'open',due_at:'2026-12-01T09:00',action_plan_id:4,created_at:'2026-12-01T00:00:00.000Z'};
 logic.rememberTaskDeletion({deleted:{},task_deletions:{}},task);
 const state={tables:{contacts:[{id:1}],transactions:[],tasks:[task]},deleted:{},task_deletions:{}};
 logic.rememberTaskDeletion(state,task);
 const buckets=logic.bucketTasks(logic.actionableTasks(state,evening),evening);
 assert.strictEqual(buckets.overdue.length+buckets.today.length+buckets.upcoming.length,0);
});

function boot(){
 const disk={value:null};
 const document={addEventListener(){},dispatchEvent(){},createElement(){return {}},querySelector(){return null}};
 const context={console,URL,URLSearchParams,crypto,TextEncoder,structuredClone,Date,queueMicrotask,Intl,logic,
  localStorage:{getItem(){return null},setItem(){},removeItem(){}},
  location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/'},
  document,navigator:{onLine:true},
  CustomEvent:class CustomEvent{constructor(type){this.type=type}},
  crmSyncLogic:logic};
 context.window=context;context.globalThis=context;
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('./sync-logic.js','utf8'),context,{filename:'sync-logic.js'});
 vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});
 disk.value=context.seed({version:1,device_id:'test',tables:{},deleted:{}});
 context.read=async()=>context.seed(structuredClone(disk.value));
 context.write=async value=>{disk.value=structuredClone(value);return disk.value};
 return {context,disk};
}

(async()=>{
 const {context,disk}=boot();
 disk.value.tables.contacts.push(
  {id:1,first_name:'Michelle',last_name:'Raymond',created_at:new Date(Date.now()-20*864e5).toISOString()},
  {id:2,first_name:'Ada',last_name:'Lovelace',created_at:{seconds:Math.floor(Date.now()/1000)-3600}}
 );
 disk.value.tables.opportunities.push(
  {id:1,contact_id:1,type:'Buyer',stage:'Showing Homes',status:'active'},
  {id:2,contact_id:1,type:'seller',stage:'Closed',status:'closed'},
  {id:3,contact_id:2,type:'buyer',stage:'New Lead',status:'Active'}
 );
 disk.value.tables.listings.push({id:1,status:'active',address:'1 Harbor'},{id:2,status:'Pending',address:'2 Harbor'});
 disk.value.tables.transactions.push(
  {id:1,status:'Under Contract',closing_date:'2026-12-09',property:'Today'},
  {id:2,status:'Under Contract',closing_date:'2026-12-28',property:'Later'},
  {id:3,status:'Closed',closing_date:'2026-12-15',property:'Done'}
 );
 disk.value.tables.tasks.push(
  {id:1,contact_id:1,title:'Share market update',status:'open',due_at:'2026-11-29T09:00'},
  {id:2,contact_id:1,title:'Undated',status:'open',due_at:''},
  {id:3,contact_id:1,title:'Done',status:'completed',due_at:'2026-12-01T09:00'},
  {id:4,contact_id:50,title:'Gone contact',status:'open',due_at:'2026-12-01T09:00'},
  {id:5,contact_id:2,title:'Tonight',status:'open',due_at:'2026-12-10T02:00:00.000Z'}
 );
 disk.value.deleted={tasks:{4:'2026-12-09T00:00:00.000Z'}};
 const realNow=Date.now;
 Date.now=()=>evening.getTime();
 const OriginalDate=Date;
 function FrozenDate(...args){return args.length?new OriginalDate(...args):new OriginalDate(evening.getTime())}
 FrozenDate.now=()=>evening.getTime();
 FrozenDate.parse=OriginalDate.parse;
 FrozenDate.UTC=OriginalDate.UTC;
 context.Date=FrozenDate;
 try{
  const counts=await context.localApi('/dashboard');
  assert.strictEqual(counts.overdue,1,'blank, completed, and missing-contact tasks are not overdue');
  assert.strictEqual(counts.dueToday,1,'8pm Central is still today when the UTC date has rolled over');
  assert.strictEqual(counts.needsAttention,2);
  assert.strictEqual(counts.activeBuyers,2,'Buyer and buyer are the same pipeline');
  assert.strictEqual(counts.activeSellers,0,'a closed seller stage does not count');
  assert.strictEqual(counts.activeListings,1,'listing status is not case sensitive');
  assert.strictEqual(counts.upcomingClosings,2,'Chicago today still includes a closing dated today');
  assert.strictEqual(counts.newLeads,1,'a timestamp-shaped created date still counts as new');
  const tasks=await context.localApi('/tasks');
  assert.ok(tasks.some(task=>task.id===5));
  assert.ok(!tasks.some(task=>task.id===4),'a tombstoned task is not returned to the task list');
 }finally{
  Date.now=realNow;
  context.Date=OriginalDate;
 }
 console.log('ok dashboard counts use the same task definition');
})().catch(error=>{console.error(error);process.exit(1)});
