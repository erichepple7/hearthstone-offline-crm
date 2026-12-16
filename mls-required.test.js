const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const logic=require('./sync-logic.js');

function extractFunction(source,name){
 const token=`function ${name}(`;
 let start=source.indexOf(token);
 if(start<0) throw new Error('missing '+name);
 if(source.slice(Math.max(0,start-6),start)==='async ')start-=6;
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

function boot(){
 const disk={value:null};
 const context={
  console,URL,URLSearchParams,crypto,TextEncoder,structuredClone,Date,queueMicrotask,
  localStorage:{getItem(){return null},setItem(){},removeItem(){}},
  location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/?offline=1'},
  document:{body:{appendChild(){}},createElement(){return {style:{},appendChild(){},click(){}}},addEventListener(){}},
  navigator:{onLine:true},
  CustomEvent:class CustomEvent{constructor(type){this.type=type}},
  crmSyncLogic:logic,
  prompt(){return null}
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

const tableNames=['contacts','opportunities','listings','transactions','tasks','activities','action_plans','communication_drafts','marketing_items','transaction_checklist','transaction_documents','contact_documents','listing_documents','task_documents','general_documents','milestone_reminders','notifications','assistant_learning'];
function canonicalTransactionStatus(value){const status=String(value||'Under Contract').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');if(['cancel','canceled','cancelled','withdrawn'].includes(status))return 'Cancelled';if(['close','closed','sold','complete','completed'].includes(status))return 'Closed';if(status==='contingent')return 'Contingent';if(status==='delayed')return 'Delayed';return 'Under Contract'}
const merge=(current,incoming)=>logic.mergeCrm(current,incoming,{tableNames,canonicalTransactionStatus});
function state(partial){return {version:1,device_id:'device',tables:Object.fromEntries(tableNames.map(name=>[name,[]])),deleted:{},...partial,tables:{...Object.fromEntries(tableNames.map(name=>[name,[]])),...partial.tables}}}

async function test(name,fn){try{await fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

(async()=>{
 await test('a new listing requires a non-blank MLS number and stores it trimmed',async()=>{
  const {context}=boot();
  await assert.rejects(context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',status:'Active'})}),/MLS number is required/);
  await assert.rejects(context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',mls:'   ',status:'Active',year_built:0})}),/MLS number is required/);
  const saved=await context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',mls:'  555  ',status:'Active',year_built:0})});
  assert.strictEqual(saved.mls,'555');
  assert.strictEqual(saved.year_built,0);
  assert.strictEqual((await context.localApi('/listings')).length,1);
 });

 await test('editing a listing blocks a blank MLS number and still allows other saves on an existing blank record',async()=>{
  const {context,disk}=boot();
  const saved=await context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',mls:'555',status:'Active',year_built:0})});
  const stored=disk.value.tables.listings.find(item=>item.id===saved.id);
  stored.mls='';
  const loaded=await context.localApi('/listings');
  assert.strictEqual(loaded.length,1);
  assert.strictEqual(loaded[0].mls,'');
  assert.strictEqual(loaded[0].year_built,0);
  const partial=await context.localApi(`/listings/${saved.id}`,{method:'PUT',body:JSON.stringify({showings:3})});
  assert.strictEqual(partial.showings,3);
  assert.strictEqual(partial.mls,'');
  await assert.rejects(context.localApi(`/listings/${saved.id}`,{method:'PUT',body:JSON.stringify({mls:'   ',address:'1 Oak'})}),/MLS number is required/);
  assert.strictEqual((await context.localApi(`/listings/${saved.id}`)).mls,'');
  const filled=await context.localApi(`/listings/${saved.id}`,{method:'PUT',body:JSON.stringify({mls:' 777 ',year_built:0})});
  assert.strictEqual(filled.mls,'777');
  assert.strictEqual(filled.year_built,0);
 });

 await test('a transaction requires an MLS number and copies one from its listing',async()=>{
  const {context}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',mls:'555',status:'Active',year_built:0})});
  await assert.rejects(context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'2 Pine',status:'Under Contract'})}),/MLS number is required/);
  await assert.rejects(context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'2 Pine',mls:'  ',status:'Under Contract'})}),/MLS number is required/);
  const copied=await context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'1 Oak',listing_id:listing.id,status:'Under Contract',year_built:0})});
  assert.strictEqual(copied.mls,'555');
  assert.strictEqual(copied.year_built,0);
  const direct=await context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'9 Bay',mls:' 888 ',status:'Contingent'})});
  assert.strictEqual(direct.mls,'888');
 });

 await test('creating a transaction from a listing copies the MLS number and refuses a listing that has none',async()=>{
  const {context,disk}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'1 Oak',mls:'555',status:'Active'})});
  const pending=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  assert.strictEqual(pending.status,'Pending');
  assert.strictEqual((await context.localApi('/transactions')).length,0);
  const created=await context.localApi(`/listings/${listing.id}/pending-transaction`,{method:'POST'});
  assert.strictEqual(created.mls,'555');
  assert.strictEqual(created.status,'Under Contract');
  const blank=await context.localApi('/listings',{method:'POST',body:JSON.stringify({address:'2 Pine',mls:'999',status:'Active'})});
  disk.value.tables.listings.find(item=>item.id===blank.id).mls='';
  await context.localApi(`/listings/${blank.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  await assert.rejects(context.localApi(`/listings/${blank.id}/pending-transaction`,{method:'POST'}),/MLS number is required/);
  assert.strictEqual((await context.localApi('/transactions')).filter(item=>Number(item.listing_id)===Number(blank.id)).length,0);
  const sold=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Sold',sold_price:10})});
  assert.strictEqual(sold.status,'Sold');
  const deals=await context.localApi('/transactions');
  assert.ok(deals.some(item=>Number(item.listing_id)===Number(listing.id)&&item.mls==='555'&&item.status==='Closed'));
  await context.localApi(`/listings/${blank.id}`,{method:'PUT',body:JSON.stringify({status:'Sold'})});
  assert.strictEqual((await context.localApi('/transactions')).filter(item=>Number(item.listing_id)===Number(blank.id)).length,0);
  assert.strictEqual((await context.localApi(`/listings/${blank.id}`)).status,'Sold');
  assert.strictEqual((await context.localApi(`/listings/${blank.id}`)).mls,'');
 });

 await test('sync keeps listings and transactions that have no MLS number',()=>{
  const stamp='2026-12-01T00:00:00.000Z';
  const remote=state({tables:{
   listings:[{id:5,address:'1 Oak',mls:'',status:'Active',year_built:0,_modified_at:stamp}],
   transactions:[{id:9,property:'1 Oak',mls:'   ',status:'Under Contract',year_built:0,_modified_at:stamp}]
  }});
  const merged=merge(state({tables:{}}),remote);
  assert.strictEqual(merged.tables.listings.length,1);
  assert.strictEqual(merged.tables.listings[0].address,'1 Oak');
  assert.strictEqual(merged.tables.listings[0].mls,'');
  assert.strictEqual(merged.tables.listings[0].year_built,0);
  assert.strictEqual(merged.tables.transactions.length,1);
  assert.strictEqual(merged.tables.transactions[0].property,'1 Oak');
  assert.strictEqual(merged.tables.transactions[0].mls,'   ');
 });

 await test('the listing and transaction screens mark and filter records that are missing an MLS number',()=>{
  const app=fs.readFileSync('./app.js','utf8');
  const css=fs.readFileSync('./styles.css','utf8');
  assert.match(app,/fields\.transactions\.splice\(fields\.transactions\.findIndex\(field=>field\[0\]==='listing_id'\)\+1,0,\['mls','MLS number','text',1\]\)/);
  assert.match(app,/listingMlsField\[3\]=1/);
  assert.match(app,/MLS number is required\./);
  assert.match(app,/Missing MLS #/);
  assert.match(app,/data-listing-group="missing-mls"/);
  assert.match(app,/data-transaction-group="missing-mls"/);
  assert.match(app,/function recordMissingMls/);
  assert.match(app,/function bindRequiredMlsField/);
  assert.match(css,/\.field-error\{/);
  const context={};
  vm.createContext(context);
  vm.runInContext(extractFunction(app,'cleanMlsNumber')+'\n'+extractFunction(app,'recordMissingMls')+'\n'+extractFunction(app,'missingMlsBadge'),context);
  context.badge=(text,kind)=>`<span class="badge ${kind}">${text}</span>`;
  assert.strictEqual(context.recordMissingMls({mls:''}),true);
  assert.strictEqual(context.recordMissingMls({mls:'   '}),true);
  assert.strictEqual(context.recordMissingMls({mls:'101'}),false);
  assert.strictEqual(context.recordMissingMls({}),true);
  assert.match(context.missingMlsBadge({mls:' '}),/Missing MLS #/);
  assert.strictEqual(context.missingMlsBadge({mls:'101'}),'');
 });

 console.log('all mls requirement tests passed');
})().catch(error=>{console.error(error);process.exit(1)});
