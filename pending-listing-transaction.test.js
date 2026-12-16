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
 const created=[];
 function element(){
  const node={className:'',dataset:{},_html:'',_byId:{},addEventListener(){},remove(){node.removed=true},querySelector(sel){return node._byId[String(sel).replace(/^#/,'')]||null}};
  Object.defineProperty(node,'innerHTML',{set(value){node._html=value;node._byId={};for(const match of String(value).matchAll(/id="([^"]+)"/g))node._byId[match[1]]={id:match[1],focus(){this.focused=true}}},get(){return node._html}});
  return node;
 }
 const document={body:{appendChild(node){created.push(node)}},createElement:element,addEventListener(){}};
 const context={
  console,URL,URLSearchParams,crypto,TextEncoder,structuredClone,Date,queueMicrotask,
  localStorage:{getItem(){return null},setItem(){},removeItem(){}},
  location:{search:'',protocol:'http:',hostname:'localhost',href:'http://localhost/?offline=1'},
  document,navigator:{onLine:true},
  CustomEvent:class CustomEvent{constructor(type){this.type=type}},
  crmSyncLogic:logic,
  esc:value=>String(value??''),
  pendingListingTransactionReviewId:null,
  invalidFormNoticeAt:0,
  toasts:[]
 };
 context.window=context;context.globalThis=context;
 context.toast=(message,bad=false)=>context.toasts.push({message,bad});
 context.apiBeforePendingListingReview=(path,options)=>context.localApi(path,options);
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('./sync-logic.js','utf8'),context,{filename:'sync-logic.js'});
 vm.runInContext(fs.readFileSync('./offline-store.js','utf8'),context,{filename:'offline-store.js'});
 const app=fs.readFileSync('./app.js','utf8');
 for(const name of ['listingAddressKey','listingTransactionIsOpen','matchingOpenListingTransaction','shouldAskToCreatePendingTransaction','askCreatePendingTransaction','offerPendingListingTransaction','revealInvalidFormField'])vm.runInContext(extractFunction(app,name),context,{filename:name+'.js'});
 disk.value=context.seed({version:1,device_id:'test',tables:{},deleted:{}});
 context.read=async()=>context.seed(structuredClone(disk.value));
 context.write=async value=>{disk.value=structuredClone(value);return disk.value};
 return {context,disk,created,app};
}

const baytowne={address:'1801 Baytowne Ave N, Miramar Beach',mls:'1016158',current_price:1850000,status:'Active'};
async function shownPrompt(created){for(let attempt=0;attempt<20;attempt++){if(created.length)return created.at(-1);await new Promise(resolve=>setTimeout(resolve,0))}throw new Error('The pending-transaction prompt did not appear')}

async function test(name,fn){try{await fn();console.log('ok',name)}catch(error){console.error('FAIL',name);throw error}}

(async()=>{
 await test('Active to Pending with no transaction saves and prompts',async()=>{
  const {context,created}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  assert.strictEqual(saved.status,'Pending');
  assert.strictEqual((await context.localApi('/transactions')).length,0);
  const transactions=await context.localApi('/transactions');
  assert.strictEqual(context.shouldAskToCreatePendingTransaction('Active',saved,transactions),true);
  const choice=context.askCreatePendingTransaction(saved);
  const shade=created.at(-1);
  assert.match(shade.innerHTML,/Create a transaction for this listing\?/);
  assert.match(shade.innerHTML,/>Create</);
  assert.match(shade.innerHTML,/>Not now</);
  assert.match(shade.innerHTML,/1801 Baytowne Ave N/);
  shade.querySelector('#pendingTransactionNotNow').onclick();
  assert.strictEqual(await choice,false);
 });

 await test('choosing Not now leaves the Pending listing without a transaction',async()=>{
  const {context,created}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  const offer=context.offerPendingListingTransaction(saved,'Active');
  (await shownPrompt(created)).querySelector('#pendingTransactionNotNow').onclick();
  assert.strictEqual(await offer,false);
  assert.strictEqual((await context.localApi('/transactions')).length,0);
  assert.strictEqual((await context.localApi(`/listings/${listing.id}`)).status,'Pending');
  assert.strictEqual(context.pendingListingTransactionReviewId,null);
 });

 await test('choosing Create makes one Under Contract transaction and opens the pending step',async()=>{
  const {context,created}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  const offer=context.offerPendingListingTransaction(saved,'Active');
  (await shownPrompt(created)).querySelector('#pendingTransactionCreate').onclick();
  assert.strictEqual(await offer,true);
  const transactions=await context.localApi('/transactions');
  assert.strictEqual(transactions.length,1);
  assert.strictEqual(transactions[0].status,'Under Contract');
  assert.strictEqual(Number(transactions[0].listing_id),Number(listing.id));
  assert.strictEqual(transactions[0].property,baytowne.address);
  assert.strictEqual(transactions[0].seller_agent_id,'me');
  assert.strictEqual(context.pendingListingTransactionReviewId,Number(listing.id));
  const again=await context.localApi(`/listings/${listing.id}/pending-transaction`,{method:'POST'});
  assert.strictEqual(Number(again.id),Number(transactions[0].id));
  assert.strictEqual((await context.localApi('/transactions')).length,1);
 });

 await test('an existing open transaction is not duplicated and does not prompt',async()=>{
  const {context,created}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  const existing=await context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:baytowne.address,listing_id:listing.id,status:'Under Contract',contract_price:1850000})});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  const transactions=await context.localApi('/transactions');
  assert.strictEqual(saved.status,'Pending');
  assert.strictEqual(transactions.length,1);
  assert.strictEqual(Number(transactions[0].id),Number(existing.id));
  assert.strictEqual(context.shouldAskToCreatePendingTransaction('Active',saved,transactions),false);
  const dialogs=created.length;
  assert.strictEqual(await context.offerPendingListingTransaction(saved,'Active'),false);
  assert.strictEqual(created.length,dialogs);
  const linked=await context.localApi(`/listings/${listing.id}/pending-transaction`,{method:'POST'});
  assert.strictEqual(Number(linked.id),Number(existing.id));
  assert.strictEqual((await context.localApi('/transactions')).length,1);
 });

 await test('a same-address open transaction counts as the match, and a cancelled one does not',async()=>{
  const {context}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  await context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'1801 Baytowne Ave N Miramar Beach',mls:'1016158',status:'Cancelled'})});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  let transactions=await context.localApi('/transactions');
  assert.strictEqual(transactions.length,1);
  assert.strictEqual(context.shouldAskToCreatePendingTransaction('Active',saved,transactions),true);
  await context.localApi(`/listings/${listing.id}/pending-transaction`,{method:'POST'});
  transactions=await context.localApi('/transactions');
  assert.strictEqual(transactions.length,2);
  assert.ok(transactions.some(item=>item.status==='Under Contract'&&Number(item.listing_id)===Number(listing.id)));
  const other=await context.localApi('/listings',{method:'POST',body:JSON.stringify({...baytowne,address:'2 Harbor Lane',mls:'222'})});
  await context.localApi('/transactions',{method:'POST',body:JSON.stringify({property:'2 Harbor Lane',mls:'222',status:'Contingent'})});
  const pending=await context.localApi(`/listings/${other.id}`,{method:'PUT',body:JSON.stringify({status:'Pending'})});
  transactions=await context.localApi('/transactions');
  assert.strictEqual(transactions.filter(item=>listingAddress(item.property)==='2harborlane').length,1);
  assert.strictEqual(context.shouldAskToCreatePendingTransaction('Active',pending,transactions),false);
 });

 await test('pipeline reconcile and a new Pending listing do not auto-create a transaction',async()=>{
  const {context}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify({...baytowne,status:'Pending'})});
  assert.strictEqual(listing.status,'Pending');
  assert.strictEqual((await context.localApi('/transactions')).length,0);
  await context.localApi('/contacts/reconcile-pipelines',{method:'POST'});
  assert.strictEqual((await context.localApi('/transactions')).length,0);
  assert.strictEqual(context.shouldAskToCreatePendingTransaction('Pending',listing,[]),false);
 });

 await test('marking a listing Sold still creates its closed transaction',async()=>{
  const {context}=boot();
  const listing=await context.localApi('/listings',{method:'POST',body:JSON.stringify(baytowne)});
  const saved=await context.localApi(`/listings/${listing.id}`,{method:'PUT',body:JSON.stringify({status:'Sold',sold_price:1800000})});
  const transactions=await context.localApi('/transactions');
  assert.strictEqual(saved.status,'Sold');
  assert.strictEqual(transactions.length,1);
  assert.strictEqual(transactions[0].status,'Closed');
  assert.strictEqual(Number(transactions[0].listing_id),Number(listing.id));
 });

 await test('an invalid listing field is scrolled into view and explained in a toast',async()=>{
  const {context}=boot();
  let scrolled=null;
  const label={textContent:'Cover image public URL'};
  const field={validationMessage:'Please enter a URL.',closest(sel){if(sel==='#modalForm')return {id:'modalForm'};if(sel==='label')return {querySelector(){return label}}},scrollIntoView(options){scrolled=options}};
  assert.strictEqual(context.revealInvalidFormField(field),true);
  assert.strictEqual(JSON.stringify(scrolled),JSON.stringify({block:'center',inline:'nearest'}));
  assert.strictEqual(JSON.stringify(context.toasts),JSON.stringify([{message:'Cover image public URL: Please enter a URL.',bad:true}]));
  assert.strictEqual(context.revealInvalidFormField(field),true);
  assert.strictEqual(context.toasts.length,1);
  assert.strictEqual(context.revealInvalidFormField({closest(){return null}}),false);
 });

 await test('toasts sit above the edit modal and the pending prompt',()=>{
  const css=fs.readFileSync('./styles.css','utf8');
  const app=fs.readFileSync('./app.js','utf8');
  assert.match(css,/\.modal\{position:fixed;z-index:2000;/);
  assert.match(css,/\.toast\{position:fixed;z-index:5000;/);
  assert.match(css,/\.pending-transaction-prompt\{position:fixed;z-index:4500;/);
  assert.match(app,/await offerPendingListingTransaction\(result,before\?\.status\)/);
  assert.match(app,/Complete the pending transaction/);
  assert.doesNotMatch(app,/pendingListingTransactionReviewId=Number\(result\.id\)/);
 });

 console.log('all pending listing transaction tests passed');
})().catch(error=>{console.error(error);process.exit(1)});

function listingAddress(value){return String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'')}
