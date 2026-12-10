const assert=require('assert');
const logic=require('./sync-logic.js');

function test(name,fn){try{fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

const dec9TenAmUtc='2026-12-09T16:00:00.000Z';
const dec9EightPmUtc='2026-12-10T02:00:00.000Z';
const contacts=[{id:1,first_name:'Margret',last_name:'Martin'},{id:2,first_name:'Chuck',last_name:'Morton'}];

test('a typed 10:00 AM stays on that Chicago day and in the hourly grid',()=>{
 const when=logic.calendarWhen('2026-12-09T10:00');
 assert.deepStrictEqual(when,{day:'2026-12-09',time:'10:00',allDay:false});
 const placed=logic.placeCalendarDay([{date:when.day,time:when.time,title:'Showings with Margret'}]);
 assert.strictEqual(placed.allDay.length,0);
 assert.strictEqual(placed.timed.length,1);
 assert.strictEqual(placed.timed[0].startMinutes,10*60);
 assert.strictEqual(placed.count,1);
});

test('1:00 PM and a date with no time land in different rows of the same day',()=>{
 assert.deepStrictEqual(logic.calendarWhen('2026-12-09T13:00'),{day:'2026-12-09',time:'13:00',allDay:false});
 assert.deepStrictEqual(logic.calendarWhen('2026-12-09'),{day:'2026-12-09',time:'',allDay:true});
 const placed=logic.placeCalendarDay([
  {title:'Contact follow-up',time:'13:00'},
  {title:'Last contact — Chuck Morton',time:''}
 ]);
 assert.deepStrictEqual(placed.timed.map(item=>item.title),['Contact follow-up']);
 assert.deepStrictEqual(placed.allDay.map(item=>item.title),['Last contact — Chuck Morton']);
 assert.strictEqual(placed.timed.length+placed.allDay.length,placed.count);
});

test('an absolute timestamp uses the Chicago clock, not the UTC date prefix or UTC hour',()=>{
 assert.deepStrictEqual(logic.calendarWhen(dec9TenAmUtc),{day:'2026-12-09',time:'10:00',allDay:false});
 assert.notStrictEqual(dec9TenAmUtc.slice(11,16),'10:00');
 assert.deepStrictEqual(logic.calendarWhen(dec9EightPmUtc),{day:'2026-12-09',time:'20:00',allDay:false});
 assert.strictEqual(dec9EightPmUtc.slice(0,10),'2026-12-10');
 const summer=logic.calendarWhen('2026-07-09T15:00:00.000Z');
 assert.deepStrictEqual(summer,{day:'2026-07-09',time:'10:00',allDay:false});
});

test('a Firestore timestamp object is a Chicago clock time',()=>{
 const seconds=Date.parse(dec9TenAmUtc)/1000;
 const when=logic.calendarWhen({seconds,nanoseconds:0});
 assert.deepStrictEqual(when,{day:'2026-12-09',time:'10:00',allDay:false});
});

test('completed showings stay on the clock, deleted tasks and removed contacts do not',()=>{
 const tasks=[
  {id:1,contact_id:1,title:'Showings with Margret',status:'completed',due_at:'2026-12-09T10:00',end_at:'2026-12-09T11:00'},
  {id:2,contact_id:1,title:'Contact follow-up',status:'open',due_at:'2026-12-09T13:00'},
  {id:3,contact_id:1,title:'Gone task',status:'open',due_at:'2026-12-09T15:00'},
  {id:4,contact_id:99,title:'Removed contact',status:'open',due_at:'2026-12-09T16:00'},
  {id:5,contact_id:null,title:'Unassigned showing',status:'open',due_at:dec9EightPmUtc},
  {id:6,contact_id:1,title:'Cancelled',status:'cancelled',due_at:'2026-12-09T09:00'},
  {id:7,contact_id:1,title:'No date',status:'open',due_at:''}
 ];
 const source={contacts,tasks,deleted:{tasks:{3:'2026-12-09T12:00:00.000Z'}}};
 const shown=tasks.filter(task=>logic.taskShowsOnCalendar(task,source)).map(task=>({id:task.id,when:logic.calendarWhen(task.due_at),completed:logic.isCompletedStatus(task.status)}));
 assert.deepStrictEqual(shown.map(item=>item.id),[1,2,5]);
 assert.strictEqual(shown[0].completed,true);
 assert.deepStrictEqual(shown[0].when,{day:'2026-12-09',time:'10:00',allDay:false});
 assert.deepStrictEqual(shown[2].when,{day:'2026-12-09',time:'20:00',allDay:false});
 const placed=logic.placeCalendarDay(shown.map(item=>({time:item.when.time,title:String(item.id)})));
 assert.deepStrictEqual(placed.timed.map(item=>item.title),['1','2','5']);
 assert.strictEqual(placed.allDay.length,0);
});

test('midnight is a timed item and the grid starts early enough to show it',()=>{
 const placed=logic.placeCalendarDay([{time:'00:30',title:'Early'}]);
 assert.strictEqual(placed.timed.length,1);
 assert.strictEqual(placed.startHour,0);
 assert.strictEqual(placed.timed[0].startMinutes,30);
});
