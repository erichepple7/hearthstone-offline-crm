const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');

function test(name,fn){try{fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

function extractFunction(source,name){
 const token=`function ${name}(`;
 const start=source.indexOf(token);
 if(start<0) throw new Error('missing '+name);
 let i=source.indexOf('{',start),depth=0,quote=null,escape=false,templateExpr=[];
 for(;i<source.length;i++){
  const c=source[i];
  if(quote){
   if(escape){escape=false;continue}
   if(c==='\\'&&quote!=='`'){escape=true;continue}
   if(quote==='`'&&c==='$'&&source[i+1]==='{'){templateExpr.push(quote);quote=null;i++;continue}
   if(c===quote) quote=null;
   continue;
  }
  if(templateExpr.length&&c==='}'){quote=templateExpr.pop();continue}
  if(c==='"'||c==="'"||c==='`'){quote=c;continue}
  if(c==='/'&&source[i+1]==='/'){while(i<source.length&&source[i]!=='\n')i++;continue}
  if(c==='{') depth++;
  else if(c==='}'){depth--;if(depth===0) return source.slice(start,i+1)}
 }
 throw new Error('unclosed '+name);
}

const app=fs.readFileSync('./app.js','utf8');
const context={crmSyncLogic:logic,esc:value=>String(value??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))};
vm.createContext(context);
for(const name of ['choicesWithCurrent','choiceOptionsHtml','dashboardGreeting','dashboardPrioritySummaryHtml','transactionClosingSettled','appUpdateGuardActive','decideAppUpdate','fieldHoldsUnsavedEdit','elementIsOpenEditor','insideHiddenModal','crmWorkIsOpen']) vm.runInContext(extractFunction(app,name),context,{filename:name+'.js'});

function selectedValues(html){
 return [...html.matchAll(/<option value="([^"]*)"([^>]*)>/g)].filter(match=>/\bselected\b/.test(match[2])).map(match=>match[1]);
}
function selectHtml(arg,value){
 const options=Array.isArray(arg?.[0])?arg:arg.map(item=>[item,item||'— Select —']);
 return context.choiceOptionsHtml(options,value);
}

const leadSources=['Referral','Open House','Property Scout','Website','Social Media','Past Client','Agent Referral','Text','Email','Other'];

test('lead source lists Text and Email and keeps the saved value selected',()=>{
 const listed=app.match(/\['source','Lead source','select',(\[[^\]]+\])\]/)[1];
 assert.deepStrictEqual(JSON.parse(JSON.stringify(vm.runInNewContext(listed))),leadSources);
 const text=selectHtml(leadSources,'Text');
 assert.deepStrictEqual(selectedValues(text),['Text']);
 const email=selectHtml(leadSources,'Email');
 assert.deepStrictEqual(selectedValues(email),['Email']);
 const referral=selectHtml(leadSources,'Referral');
 assert.deepStrictEqual(selectedValues(referral),['Referral']);
 assert.strictEqual((referral.match(/value="Referral"/g)||[]).length,1);
});

test('a lead source outside the list stays selected instead of falling back to Referral',()=>{
 const html=selectHtml(leadSources,'Zillow');
 assert.deepStrictEqual(selectedValues(html),['Zillow']);
 assert.strictEqual((html.match(/value="Zillow"/g)||[]).length,1);
 assert.ok(html.includes('>Zillow</option>'));
});

test('other selects keep the current value, including one that is not in the list',()=>{
 const reminder=selectHtml([[0,'No reminder'],[60,'1 hour before'],[1440,'1 day before']],0);
 assert.deepStrictEqual(selectedValues(reminder),['0']);
 assert.strictEqual((reminder.match(/value="0"/g)||[]).length,1);
 const customReminder=selectHtml([[0,'No reminder'],[60,'1 hour before']],30);
 assert.deepStrictEqual(selectedValues(customReminder),['30']);
 const timeline=selectHtml(['','Hot and ready','1–3 months','3+ months'],'');
 assert.deepStrictEqual(selectedValues(timeline),['']);
 const stage=context.choiceOptionsHtml(['New Lead','Showing Homes','Under Contract'],'Showing Homes');
 assert.deepStrictEqual(selectedValues(stage),['Showing Homes']);
 const customStage=context.choiceOptionsHtml(['New Lead','Contacted'],'Appointment Set');
 assert.deepStrictEqual(selectedValues(customStage),['Appointment Set']);
 const buyer=context.choiceOptionsHtml([[7,'Ada Lovelace']],'');
 assert.deepStrictEqual(selectedValues(buyer),[]);
 const missingBuyer=context.choiceOptionsHtml([[7,'Ada Lovelace']],42);
 assert.deepStrictEqual(selectedValues(missingBuyer),['42']);
 const agent=context.choiceOptionsHtml([['me','Eric Hepple (Me)'],[4,'Pat Agent']],'me');
 assert.deepStrictEqual(selectedValues(agent),['me']);
 const outsideAgent=context.choiceOptionsHtml([['me','Eric Hepple (Me)']],'15');
 assert.deepStrictEqual(selectedValues(outsideAgent),['15']);
});

test('closing-soon notifications skip Closed, Cancelled, and Canceled',()=>{
 for(const status of ['Closed','closed','Cancelled','Canceled','canceled',' Canceled ']) assert.strictEqual(context.transactionClosingSettled(status),true,status);
 for(const status of ['Under Contract','Contingent','Delayed','Pending','',null]) assert.strictEqual(context.transactionClosingSettled(status),false,String(status));
 assert.match(app,/transactionClosingSettled\(tx\.status\)/);
});

test('the Today banner counts due today separately from overdue',()=>{
 assert.strictEqual(context.dashboardPrioritySummaryHtml({today:[],overdue:[{id:1},{id:2}]}),'<strong>0 due today</strong><em>2 overdue</em>');
 assert.strictEqual(context.dashboardPrioritySummaryHtml({today:[{id:1},{id:2},{id:3}],overdue:[]}),'<strong>3 due today</strong>');
 assert.strictEqual(context.dashboardPrioritySummaryHtml({today:[{id:1}],overdue:[{id:2}]}),'<strong>1 due today</strong><em>1 overdue</em>');
 assert.match(app,/dashboardPrioritySummaryHtml\(taskBuckets\(\)\)/);
 assert.doesNotMatch(app,/to do today/);
});

test('the dashboard greeting follows the America/Chicago hour',()=>{
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-09T14:00:00.000Z')),'GOOD MORNING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-09T17:59:00.000Z')),'GOOD MORNING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-09T18:00:00.000Z')),'GOOD AFTERNOON');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-09T22:59:00.000Z')),'GOOD AFTERNOON');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-09T23:00:00.000Z')),'GOOD EVENING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-10T05:30:00.000Z')),'GOOD EVENING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-12-10T06:00:00.000Z')),'GOOD MORNING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-07-09T15:00:00.000Z')),'GOOD MORNING');
 assert.strictEqual(context.dashboardGreeting(new Date('2026-07-09T22:00:00.000Z')),'GOOD EVENING');
 assert.match(app,/header\(dashboardGreeting\(\)/);
 assert.doesNotMatch(app,/header\('GOOD MORNING'/);
});

test('task surfaces refresh when the tab is visible again and on a one-minute timer',()=>{
 assert.match(app,/document\.addEventListener\('visibilitychange',\(\)=>\{if\(document\.visibilityState==='visible'\)scheduleTaskSurfaceRefresh\(\)\}/);
 assert.match(app,/window\.addEventListener\('focus',\(\)=>\{if\(document\.visibilityState==='visible'\)scheduleTaskSurfaceRefresh\(\)\}/);
 assert.match(app,/setInterval\(\(\)=>\{if\(document\.visibilityState==='visible'\)scheduleTaskSurfaceRefresh\(\)\},60000\)/);
});

test('changed scripts use the next cache busters',()=>{
 const sw=fs.readFileSync('./sw.js','utf8');
 const html=fs.readFileSync('./index.html','utf8');
 assert.match(sw,/eric-hepple-crm-v302/);
 assert.match(sw,/app\.js\?v=241/);
 assert.match(html,/app\.js\?v=241/);
 assert.match(sw,/offline-store\.js\?v=100/);
 assert.match(html,/offline-store\.js\?v=100/);
 assert.match(sw,/styles\.css\?v=111/);
 assert.match(html,/styles\.css\?v=111/);
 assert.match(sw,/cloud-sync\.js\?v=77/);
 assert.match(html,/cloud-sync\.js\?v=77/);
 assert.match(app,/sw\.js\?v=158/);
 assert.match(app,/crmSwCache='eric-hepple-crm-v302'/);
 assert.match(app,/crmAppVersion='241'/);
});

function fakeDoc({modalHidden=true,active=null,fields=[]}={}){
 const modal={classList:{contains(name){return name==='hidden'&&modalHidden}}};
 return {activeElement:active,querySelector(sel){return sel==='#modal'?modal:null},querySelectorAll(){return fields}};
}
test('an app update reloads once, and waits when a form, modal, or unsaved edit is open',()=>{
 assert.strictEqual(context.decideAppUpdate({guardActive:false,workOpen:false}).action,'reload');
 assert.strictEqual(context.decideAppUpdate({guardActive:false,workOpen:true}).action,'banner');
 assert.strictEqual(context.decideAppUpdate({guardActive:true,workOpen:false}).action,'ignore');
 assert.strictEqual(context.decideAppUpdate({guardActive:true,workOpen:true}).action,'ignore');
 const now=1_700_000_000_000;
 assert.strictEqual(context.appUpdateGuardActive(now-10_000,now),true);
 assert.strictEqual(context.appUpdateGuardActive(now-20_000,now),false);
 assert.strictEqual(context.appUpdateGuardActive(0,now),false);
 assert.strictEqual(context.appUpdateGuardActive('',now),false);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({modalHidden:true})),false);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({modalHidden:false})),true);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({fields:[{tagName:'INPUT',type:'text',id:'notes',value:'Called the client',defaultValue:'',disabled:false}]})),true);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({fields:[{tagName:'INPUT',type:'search',id:'globalSearch',value:'ada',defaultValue:'',disabled:false}]})),false);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({fields:[{tagName:'SELECT',id:'source',disabled:false,options:[{value:'Referral',selected:true,defaultSelected:true}]}]})),false);
 const text={value:'Text',selected:true,defaultSelected:false},referral={value:'Referral',selected:false,defaultSelected:true};
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({fields:[{tagName:'SELECT',id:'source',disabled:false,options:[referral,text]}]})),true);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({active:{tagName:'TEXTAREA',id:'note',type:'textarea',isContentEditable:false}})),true);
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({active:{tagName:'INPUT',id:'globalSearch',type:'search',isContentEditable:false}})),false);
 const hiddenModal={classList:{contains(name){return name==='hidden'}}};
 const hiddenField={tagName:'INPUT',type:'text',id:'notes',value:'draft',defaultValue:'',disabled:false,closest(sel){return sel==='#modal'?hiddenModal:null}};
 assert.strictEqual(context.crmWorkIsOpen(fakeDoc({modalHidden:true,active:hiddenField,fields:[hiddenField]})),false);
 assert.match(app,/Tap to update/);
 assert.match(app,/crm_sw_update_reload/);
 assert.match(app,/controllerchange/);
 assert.match(app,/handleServiceWorkerControllerChange/);
});

console.log('all display fix tests passed');
