/* Shared CRM merge rules.
   Cloud copies come back with different key order than we wrote, so sync
   compares a canonical form and only writes when the data actually changed.
   Deletions are tombstones. A newer copy of the same record must not bring a
   deleted or completed task back, including a duplicate that was saved on
   another device before the deletion or completion. */
(function(root){
 function canonicalize(value){
  if(value===null||typeof value!=='object')return value;
  if(typeof value.toDate==='function'){try{return value.toDate().toISOString()}catch{return String(value)}}
  if(value instanceof Date)return value.toISOString();
  if(Array.isArray(value))return value.map(canonicalize);
  const out={};
  for(const key of Object.keys(value).sort()){
   if(value[key]===undefined)continue;
   out[key]=canonicalize(value[key]);
  }
  return out;
 }
 function canonicalSerialize(value){return JSON.stringify(canonicalize(value))}
 function normalizeCloud(value){return canonicalize(value)}
 const DOCUMENT_TABLES=['contact_documents','transaction_documents','listing_documents','task_documents','general_documents'];
 function compareRowIds(a,b){
  const left=String(a?.id??''),right=String(b?.id??'');
  if(left<right)return -1;
  if(left>right)return 1;
  return 0;
 }
 function cloudPayload(source){
  const value=JSON.parse(JSON.stringify(source||{}));
  value.tables=value.tables||{};
  for(const table of DOCUMENT_TABLES)value.tables[table]=(value.tables[table]||[]).filter(row=>row&&row.cloud_file_id).map(row=>{const {data,...rest}=row;return rest});
  // Row order is not part of the CRM. Two devices that saved the same
  // records in a different order must not keep rewriting the cloud copy.
  // Every other stored field stays in the upload, including last_contact,
  // updated_at, and names that were typed or imported.
  for(const table of Object.keys(value.tables)){
   if(!Array.isArray(value.tables[table]))continue;
   value.tables[table]=value.tables[table].slice().sort(compareRowIds);
   if(!value.tables[table].length)delete value.tables[table];
  }
  if(value.deleted&&!Object.keys(value.deleted).length)delete value.deleted;
  if(value.task_deletions&&!Object.keys(value.task_deletions).length)delete value.task_deletions;
  delete value.device_id;
  delete value.modified_at;
  return value;
 }
 function hashView(value){
  if(Array.isArray(value))return value.map(hashView);
  if(!value||typeof value!=='object')return value;
  const out={};
  for(const key of Object.keys(value)){
   if(key==='updated_at'||key==='_modified_at'||key==='device_id'||key==='modified_at')continue;
   if(key==='priority'&&(value[key]==='Medium'||value[key]===''))continue;
   if(key==='reminder_minutes'&&(value[key]===0||value[key]==='0'))continue;
   if((key==='completed_at'||key==='reminder_sent_at')&&value[key]==null)continue;
   if(key==='data'&&value.cloud_file_id)continue;
   let child=value[key];
   if((key==='roles'||key==='tags')&&Array.isArray(child))child=[...child].map(String).sort();
   out[key]=hashView(child);
  }
  if(out.tables){
   for(const table of Object.keys(out.tables)){
    if(!Array.isArray(out.tables[table]))continue;
    out.tables[table]=out.tables[table].slice().sort(compareRowIds);
    if(!out.tables[table].length)delete out.tables[table];
   }
  }
  return out;
 }
 const FIRESTORE_SAFE_BYTES=1000000;
 const CLOUD_CHUNK_BYTES=700000;
 function digest(text){
  let h1=2166136261,h2=5381,h3=0;
  for(let i=0;i<text.length;i++){
   const code=text.charCodeAt(i);
   h1=Math.imul(h1^code,16777619);
   h2=(Math.imul(h2,33)^code)>>>0;
   h3=(h3+code*(i+1))>>>0;
  }
  return (h1>>>0).toString(16)+(h2>>>0).toString(16)+(h3>>>0).toString(16);
 }
 function shortHash(value){return digest(canonicalSerialize(hashView(value)))}
 function legacyShortHash(value){return digest(canonicalSerialize(value))}
 function chunkDocumentBytes(body){return utf8Length({body})}
 function bucketIndex(id,count){
  let hash=2166136261;
  for(const character of String(id??'')){hash^=character.charCodeAt(0);hash=Math.imul(hash,16777619)}
  return (hash>>>0)%count;
 }
 function sliceBody(id,body){
  const json=JSON.stringify(body),parts=[];
  for(let start=0,part=0;start<json.length;start+=100000,part++)parts.push({id:`${id}__s${part}`,body:{__slice:json.slice(start,start+100000),__part:part,__of:id}});
  return parts;
 }
 function packBody(id,body){
  const hash=shortHash(body);
  if(chunkDocumentBytes(body)<=CLOUD_CHUNK_BYTES)return [{id,body,hash}];
  return sliceBody(id,body).map(piece=>({...piece,hash:shortHash(piece.body)}));
 }
 function splitRows(table,rows){
  const base=`t_${table}`;
  if(!rows.length)return [];
  if(chunkDocumentBytes(rows)<=CLOUD_CHUNK_BYTES)return packBody(base,rows);
  for(const count of [4,8,16,32,64,128,256]){
   const groups=Array.from({length:count},()=>[]);
   for(const row of rows)groups[bucketIndex(row&&row.id,count)].push(row);
   if(groups.every(group=>chunkDocumentBytes(group)<=CLOUD_CHUNK_BYTES))return groups.flatMap((group,index)=>group.length?packBody(`${base}__${count}_${index}`,group):[]);
  }
  return rows.flatMap(row=>packBody(`${base}__row_${String(row&&row.id!=null?row.id:'row').replace(/[^A-Za-z0-9_-]/g,'_').slice(0,80)}`,[row]));
 }
 function splitCloudState(payload){
  const source=payload||{},tables=source.tables||{},pieces=[];
  for(const table of Object.keys(tables).sort())pieces.push(...splitRows(table,Array.isArray(tables[table])?tables[table]:[]));
  const meta={};
  for(const key of Object.keys(source).sort())if(key!=='tables')meta[key]=source[key];
  if(!Object.keys(meta).length)return pieces;
  if(chunkDocumentBytes(meta)<=CLOUD_CHUNK_BYTES)return pieces.concat(packBody('meta',meta));
  const deleted=meta.deleted||{},rest={...meta};
  delete rest.deleted;
  if(Object.keys(rest).length)pieces.push(...packBody('meta',rest));
  for(const table of Object.keys(deleted).sort())pieces.push(...packBody(`del_${table}`,{deleted:{[table]:deleted[table]}}));
  return pieces;
 }
 function tableNameFromChunkId(id){
  const rest=String(id||'').slice(2),cut=rest.indexOf('__');
  return cut===-1?rest:rest.slice(0,cut);
 }
 function applyCloudPiece(state,id,body){
  if(!body||typeof body!=='object')return;
  if(id==='meta'){
   const deleted=body.deleted;
   Object.assign(state,body);
   state.tables=state.tables||{};
   state.deleted={...(state.deleted||{}),...(deleted||{})};
   if(deleted)state.deleted=Object.assign(state.deleted,deleted);
   return;
  }
  if(String(id).startsWith('del_')){state.deleted={...(state.deleted||{}),...(body.deleted||{})};return}
  if(String(id).startsWith('t_')){
   const table=tableNameFromChunkId(id);
   state.tables[table]=[...(state.tables[table]||[]),...(Array.isArray(body)?body:[])];
  }
 }
 function assembleCloudState(pieces){
  const state={tables:{},deleted:{}},slices=new Map();
  for(const piece of pieces||[]){
   const body=piece&&piece.body;
   if(body&&typeof body.__slice==='string'){
    const key=body.__of||String(piece.id).replace(/__s\d+$/,'');
    const list=slices.get(key)||[];
    list.push(body);
    slices.set(key,list);
    continue;
   }
   applyCloudPiece(state,piece.id,body);
  }
  for(const [id,parts] of slices){
   const json=parts.sort((a,b)=>a.__part-b.__part).map(part=>part.__slice).join('');
   applyCloudPiece(state,id,JSON.parse(json));
  }
  for(const table of Object.keys(state.tables))state.tables[table].sort(compareRowIds);
  if(!Object.keys(state.deleted).length)delete state.deleted;
  return state;
 }
 function utf8Length(value){
  const text=typeof value==='string'?value:JSON.stringify(value??null);
  if(typeof TextEncoder!=='undefined')return new TextEncoder().encode(text).length;
  return text.length;
 }
 function cloudPayloadTooLarge(payload){return utf8Length(payload)>FIRESTORE_SAFE_BYTES}
 function firestoreQuotaDay(date=new Date()){
  try{return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(date)}
  catch{return date.toISOString().slice(0,10)}
 }
 function addFirestoreUse(usage,kind,count,day){
  const next={
   day:usage?.day,
   reads:Number(usage?.reads||0),
   writes:Number(usage?.writes||0),
   deletes:Number(usage?.deletes||0),
   session:{
    reads:Number(usage?.session?.reads||0),
    writes:Number(usage?.session?.writes||0),
    deletes:Number(usage?.session?.deletes||0)
   }
  };
  if(next.day!==day){next.day=day;next.reads=0;next.writes=0;next.deletes=0}
  if(kind==='reads'||kind==='writes'||kind==='deletes'){
   next[kind]+=count;
   next.session[kind]+=count;
  }
  return next;
 }
 const QUOTA_BACKOFF_MS=[2*60*1000,5*60*1000,15*60*1000,30*60*1000,60*60*1000];
 const REJECTED_BACKOFF_MS=[10*60*1000,30*60*1000,60*60*1000];
 function cloudErrorPolicy(error,attempt=1){
  const code=String(error?.code||'').toLowerCase();
  const message=String(error?.message||'');
  const status=Number(error?.status||error?.httpStatus||0);
  const nth=Math.max(1,Number(attempt)||1);
  const quota=code==='resource-exhausted'||status===429||/quota exceeded|resource exhausted/i.test(message);
  const tooBig=Boolean(error?.tooBig)||/maximum size|too large|longer than 1048576|exceeds the maximum/i.test(message);
  const rejected=tooBig||code==='invalid-argument'||code==='failed-precondition'||status===400||/bad request/i.test(message);
  if(quota)return {action:'pause',kind:'quota',retryMs:QUOTA_BACKOFF_MS[Math.min(nth-1,QUOTA_BACKOFF_MS.length-1)],label:'Cloud limit reached — saved here',stopListeners:true};
  if(rejected)return {action:'pause',kind:'rejected',retryMs:REJECTED_BACKOFF_MS[Math.min(nth-1,REJECTED_BACKOFF_MS.length-1)],label:'Cloud rejected sync — saved here',stopListeners:true};
  const retryMs=Math.min(5*60*1000,5000*2**Math.min(nth-1,6));
  return {action:'pause',kind:'transient',retryMs,label:'Sync error — saved here',stopListeners:code==='unavailable'||code==='deadline-exceeded'||code==='aborted'};
 }
 function automaticSyncBudget(stamps,now,{windowMs=60000,max=30}={}){
  const recent=(stamps||[]).filter(stamp=>now-stamp<windowMs);
  recent.push(now);
  return {stamps:recent,tripped:recent.length>max};
 }
 function repeatedContentWrites(entries,hash,now,{windowMs=60000,max=3}={}){
  const recent=(entries||[]).filter(item=>item&&now-item.at<windowMs);
  recent.push({hash,at:now});
  return {entries:recent,tripped:recent.filter(item=>item.hash===hash).length>max};
 }
 function listenRetryDelay(attempt,{baseMs=2000,capMs=60000}={}){
  const nth=Math.max(1,Number(attempt)||1);
  return Math.min(capMs,baseMs*2**Math.min(nth-1,8));
 }
 function idleReadBudget(entries,count,now,{windowMs=10*60*1000,max=300}={}){
  const recent=(entries||[]).filter(item=>item&&now-item.at<windowMs);
  recent.push({at:now,count:Number(count)||0});
  const total=recent.reduce((sum,item)=>sum+item.count,0);
  return {entries:recent,total,tripped:total>max};
 }
 function manifestChunkDiff(state,manifestHashes){
  const local=Object.fromEntries(splitCloudState(cloudPayload(state)).map(piece=>[piece.id,piece.hash]));
  const cloud=manifestHashes||{};
  const rows=Object.keys({...local,...cloud}).sort().map(id=>({id,local:local[id]||'',cloud:cloud[id]||'',same:Boolean(local[id]&&local[id]===cloud[id])}));
  return {rows,matches:rows.every(row=>row.same)};
 }
 // matches is not a separate opinion. It is true only when every part is same.
 function hashReport(state,manifestHashes){
  const diff=manifestChunkDiff(state,manifestHashes);
  return {matches:diff.rows.every(row=>row.same),parts:diff.rows};
 }
 const CONTACT_ROLE_OPTIONS=['Buyer','Seller','Agent','Title Company','Insurance','Appraiser','Inspector','Past Client'];
 function calendarDay(value){
  const text=String(value??'').trim();
  if(!text)return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(text))return text;
  const parsed=Date.parse(text);
  if(!Number.isFinite(parsed))return '';
  const date=new Date(parsed);
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
 }
 function canonicalRoleName(role){
  const text=String(role??'').replace(/\s+/g,' ').trim();
  if(!text||/^(true|false|0|1|yes|no)$/i.test(text))return '';
  return CONTACT_ROLE_OPTIONS.find(option=>option.toLowerCase()===text.toLowerCase())||text;
 }
 function normalizeContactRoles(value,record){
  const found=[];
  const add=role=>{
   const canonical=canonicalRoleName(role);
   if(!canonical||found.some(item=>item.toLowerCase()===canonical.toLowerCase()))return;
   found.push(canonical);
  };
  const visit=item=>{
   if(item==null||item===false||item==='')return;
   if(Array.isArray(item)){item.forEach(visit);return}
   if(typeof item==='object'){
    for(const [key,val] of Object.entries(item)){
     if(val===false||val===0||val==='false'||val==='0'||val==null||val==='')continue;
     if(/^\d+$/.test(key))add(val);
     else if(val===true||val===1||val==='true'||val==='1')add(key);
    }
    return;
   }
   String(item).split(/[,|;]/).forEach(add);
  };
  visit(value);
  if(record&&typeof record==='object'){
   if(record.role)add(record.role);
   if(record.buyer===true||record.is_buyer===true||record.isBuyer===true)add('Buyer');
   if(record.seller===true||record.is_seller===true||record.isSeller===true)add('Seller');
  }
  return found;
 }
 function roleIsSelected(stored,roleName,record){return normalizeContactRoles(stored,record).some(role=>role.toLowerCase()===String(roleName||'').trim().toLowerCase())}
 function contactRoleKey(contact){return normalizeContactRoles(contact?.roles,contact).map(role=>role.toLowerCase()).sort().join('|')}
 function onboardingAlreadySatisfied(contact,plan,context={}){
  const source=String(plan?.source||'').toLowerCase();
  if(!['buyer','seller'].includes(source))return false;
  const plans=context.actionPlans||[];
  const planIds=new Set(plans.filter(item=>String(item.source||'').toLowerCase()===source).map(item=>Number(item.id)));
  if(plan?.id!=null)planIds.add(Number(plan.id));
  const steps=new Set((plan?.steps||[]).map(step=>String(step.title||'').trim().toLowerCase()).filter(Boolean));
  const tasks=(context.tasks||[]).filter(task=>Number(task.contact_id)===Number(contact?.id));
  if(tasks.some(task=>planIds.has(Number(task.action_plan_id))))return true;
  if(steps.size&&tasks.some(task=>steps.has(String(task.title||'').trim().toLowerCase())&&/action plan/i.test(String(task.notes||''))))return true;
  if(planIds.has(Number(contact?.behavior_plan_id))&&contact?.behavior_plan_started_at)return true;
  const firstStage=new Set(['','new lead']);
  return (context.opportunities||[]).some(item=>Number(item.contact_id)===Number(contact?.id)&&String(item.type||'').toLowerCase()===source&&!firstStage.has(String(item.stage||'').trim().toLowerCase()));
 }
 function laterLastContact(left,right){
  const a=Date.parse(left||''),b=Date.parse(right||'');
  const aOk=Number.isFinite(a),bOk=Number.isFinite(b);
  if(aOk&&bOk)return a>=b?left:right;
  if(aOk)return left;
  if(bOk)return right;
  return left||right||'';
 }
 function keepLaterLastContact(chosen,other){
  if(!chosen||!other)return chosen;
  // A newer record can carry a date the user typed. Do not let an older
  // automatic "today" replace that date during sync.
  if(chosen.last_contact_explicit)return chosen;
  const last=laterLastContact(chosen.last_contact,other.last_contact);
  if(!last||String(last)===String(chosen.last_contact||''))return chosen;
  const next={...chosen,last_contact:last};
  if(other.last_contact_explicit&&String(last)===String(other.last_contact||''))next.last_contact_explicit=true;
  return next;
 }
 function shouldAdvanceLastContact(contact,activityAt){
  const stored=Date.parse(contact?.last_contact||'');
  const at=Date.parse(activityAt||'');
  if(!Number.isFinite(at))return false;
  if(!Number.isFinite(stored))return true;
  if(contact?.last_contact_explicit)return false;
  return at>stored;
 }
 function resolveSavedLastContact(previous,submitted,{explicit=false}={}){
  const day=calendarDay(submitted);
  const previousDay=calendarDay(previous?.last_contact);
  if(!day)return {omit:true};
  if(previous&&day===previousDay)return {omit:true};
  if(explicit)return {last_contact:day,last_contact_explicit:true};
  return {last_contact:submitted,last_contact_explicit:false};
 }
 function resolveActivityLastContact(contact,occurred,{explicit=false,automatic=false}={}){
  const current=contact?.last_contact||'';
  const stored=Date.parse(current||'');
  const at=occurred||'';
  const next=Date.parse(at||'');
  if(explicit){
   const day=calendarDay(at)||at;
   return {last_contact:day,last_contact_explicit:true,changed:String(current)!==String(day)||contact?.last_contact_explicit!==true};
  }
  if(!Number.isFinite(next))return {last_contact:current,last_contact_explicit:Boolean(contact?.last_contact_explicit),changed:false};
  if(automatic&&contact?.last_contact_explicit&&(!Number.isFinite(stored)||next<=stored))return {last_contact:current,last_contact_explicit:true,changed:false};
  if(!Number.isFinite(stored)||next>=stored)return {last_contact:at,last_contact_explicit:false,changed:String(current)!==String(at)||contact?.last_contact_explicit===true};
  return {last_contact:current,last_contact_explicit:Boolean(contact?.last_contact_explicit),changed:false};
 }
 function needsCloudWrite(localState,remoteState){
  return shortHash(cloudPayload(localState))!==shortHash(cloudPayload(remoteState||{}));
 }
 function sameCloudState(a,b){return shortHash(cloudPayload(a))===shortHash(cloudPayload(b))}
 function taskIdentityKey(task){
  if(!task)return '';
  const parts=[Number(task.contact_id||0),Number(task.transaction_id||0),Number(task.listing_id||0),Number(task.action_plan_id||0),String(task.automation_key||'')];
  if(!parts.some(part=>part&&part!=='0'))return '';
  return [...parts,String(task.title||'').trim().toLowerCase(),String(task.due_at||'').slice(0,10)].join('|');
 }
 function isCompletedStatus(status){return ['completed','complete','done'].includes(String(status||'').trim().toLowerCase())}
 function recordTime(row){return Date.parse(row?._modified_at||row?.updated_at||row?.created_at||0)||0}
 function laterStamp(a,b){return [a,b].filter(Boolean).sort().at(-1)||''}
 function tombstoneStamp(value){return typeof value==='string'?value:value?.at||''}
 function rememberTaskDeletion(state,task){
  const key=taskIdentityKey(task);if(!key)return;
  const at=tombstoneStamp(state.deleted?.tasks?.[String(task.id)])||new Date().toISOString();
  state.task_deletions=state.task_deletions||{};
  if(!state.task_deletions[key]||Date.parse(at)>=Date.parse(state.task_deletions[key]))state.task_deletions[key]=at;
 }
 function mergeStampMaps(current,incoming){
  const merged={...(current||{})};
  for(const [key,value] of Object.entries(incoming||{})){
   const stamp=tombstoneStamp(value);
   if(!stamp)continue;
   if(!merged[key]||Date.parse(stamp)>Date.parse(tombstoneStamp(merged[key])))merged[key]=stamp;
  }
  return merged;
 }
 function reconcileTasks(state){
  state.tables=state.tables||{};
  state.tables.tasks=state.tables.tasks||[];
  state.deleted=state.deleted||{};
  if(state.deleted.tasks)state.deleted.tasks=mergeStampMaps(state.deleted.tasks,{});
  const deletions=state.task_deletions||{};
  const kept=[];
  for(const task of state.tables.tasks){
   const id=String(task.id);
   if(Object.prototype.hasOwnProperty.call(state.deleted.tasks||{},id))continue;
   const key=taskIdentityKey(task),deletedAt=key&&deletions[key];
   if(deletedAt){
    const born=task.created_at?Date.parse(task.created_at):0;
    if(!(born>Date.parse(deletedAt))){
     state.deleted.tasks=state.deleted.tasks||{};
     if(!state.deleted.tasks[id])state.deleted.tasks[id]=deletedAt;
     continue;
    }
   }
   kept.push(task);
  }
  const completed=new Map();
  for(const task of kept){
   if(!isCompletedStatus(task.status))continue;
   const key=taskIdentityKey(task);if(!key)continue;
   const prior=completed.get(key);
   if(!prior||recordTime(task)>=recordTime(prior))completed.set(key,task);
  }
  for(const task of kept){
   if(isCompletedStatus(task.status)){if(task.status!=='completed')task.status='completed';continue}
   const winner=completed.get(taskIdentityKey(task));
   if(!winner)continue;
   const born=task.created_at?Date.parse(task.created_at):0;
   const doneAt=Date.parse(winner.completed_at||winner._modified_at||0)||0;
   if(task.created_at&&born>doneAt)continue;
   task.status='completed';
   task.completed_at=winner.completed_at||winner._modified_at||task.completed_at||null;
   task._modified_at=laterStamp(task._modified_at,winner._modified_at)||task._modified_at;
   const note='Kept completed because this same task was already closed.';
   if(!String(task.notes||'').includes(note))task.notes=[task.notes,note].filter(Boolean).join('\n\n');
  }
  state.tables.tasks=kept;
  return state;
 }
 function mergeCrm(current,incoming,options={}){
  const tableNames=options.tableNames||[];
  const canonicalTransactionStatus=options.canonicalTransactionStatus||(value=>value);
  current=current||{};
  incoming=canonicalize(incoming||{});
  current.tables=current.tables||{};
  incoming.tables=incoming.tables||{};
  current.deleted=current.deleted||{};
  for(const key of Object.keys(incoming)){
   if(['tables','deleted','task_deletions','device_id','modified_at'].includes(key))continue;
   if(current[key]===undefined)current[key]=incoming[key];
  }
  current.task_deletions=mergeStampMaps(current.task_deletions,incoming.task_deletions);
  if(!Object.keys(current.task_deletions).length)delete current.task_deletions;
  for(const table of tableNames){
   current.tables[table]=current.tables[table]||[];
   incoming.tables[table]=incoming.tables[table]||[];
   const map=new Map(current.tables[table].map(row=>[String(row.id),row]));
   for(const source of incoming.tables[table]){
    const row={...source},old=map.get(String(row.id)),a=recordTime(old),b=recordTime(row);
    if(table==='tasks'&&old&&isCompletedStatus(old.status)!==isCompletedStatus(row.status)&&(isCompletedStatus(old.status)||isCompletedStatus(row.status))){
     const completed=isCompletedStatus(old.status)?old:row,other=completed===old?row:old;
     map.set(String(row.id),{...other,...completed,status:'completed',completed_at:completed.completed_at||completed._modified_at||completed.updated_at||completed.created_at||'',_modified_at:laterStamp(old._modified_at,row._modified_at)||completed._modified_at||completed.created_at||''});
     continue;
    }
    if(table==='transactions'&&old&&canonicalTransactionStatus(old.status)!==canonicalTransactionStatus(row.status)){
     const oldFinal=['Closed','Cancelled'].includes(canonicalTransactionStatus(old.status)),rowFinal=['Closed','Cancelled'].includes(canonicalTransactionStatus(row.status));
     if(oldFinal!==rowFinal){
      const finalRecord=oldFinal?old:row,rest=oldFinal?row:old;
      map.set(String(row.id),{...rest,...finalRecord,status:canonicalTransactionStatus(finalRecord.status),status_finalized_at:finalRecord.status_finalized_at||finalRecord.updated_at||finalRecord._modified_at||finalRecord.created_at||'',_modified_at:laterStamp(old._modified_at,row._modified_at)||finalRecord._modified_at||finalRecord.created_at||''});
      continue;
     }
    }
    if(!old||b>=a){let chosen=old?.data&&!row.data?{...row,data:old.data}:row;if(table==='contacts')chosen=keepLaterLastContact(chosen,old);map.set(String(row.id),chosen);continue}
    if(table==='contacts'){const chosen=keepLaterLastContact(old,row);if(chosen!==old)map.set(String(row.id),chosen)}
   }
   const deleted=mergeStampMaps(current.deleted[table],incoming.deleted?.[table]);
   if(Object.keys(deleted).length||current.deleted[table]||incoming.deleted?.[table])current.deleted[table]=deleted;
   current.tables[table]=[...map.values()].filter(row=>!Object.prototype.hasOwnProperty.call(deleted,String(row.id)));
  }
  return reconcileTasks(current);
 }
 const TASK_TIME_ZONE='America/Chicago';
 function zonedParts(date,timeZone){
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const map={};
  for(const part of fmt.formatToParts(date)) if(part.type!=='literal') map[part.type]=part.value;
  let hour=Number(map.hour);
  if(hour===24) hour=0;
  return {year:Number(map.year),month:Number(map.month),day:Number(map.day),hour,minute:Number(map.minute),second:Number(map.second)};
 }
 function chicagoDay(value=new Date()){
  const date=value instanceof Date?value:new Date(value);
  if(Number.isNaN(date.getTime())) return '';
  const p=zonedParts(date,TASK_TIME_ZONE);
  return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
 }
 function addCalendarDays(day,days){
  const [y,m,d]=String(day||'').split('-').map(Number);
  if(!y||!m||!d) return '';
  const dt=new Date(Date.UTC(y,m-1,d+Number(days||0)));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
 }
 function zonedTimeToUtc(day,time,timeZone=TASK_TIME_ZONE){
  const [y,m,d]=String(day).split('-').map(Number);
  const [hh,mm,ss]=String(time||'00:00:00').split(':').map(n=>Number(n||0));
  const wallAsUtc=Date.UTC(y,m-1,d,hh,mm,ss||0);
  const offset=instant=>{const p=zonedParts(new Date(instant),timeZone);return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-instant};
  let utc=wallAsUtc-offset(wallAsUtc);
  utc=wallAsUtc-offset(utc);
  return new Date(utc);
 }
 function dueDay(value){
  const text=String(value??'').trim();
  if(!text) return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const naive=/^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}/.exec(text);
  if(naive&&!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) return naive[1];
  const parsed=Date.parse(text);
  if(!Number.isFinite(parsed)) return '';
  return chicagoDay(new Date(parsed));
 }
 function taskTiming(value,now=new Date()){
  const text=String(value??'').trim();
  if(!text) return 'undated';
  const today=chicagoDay(now);
  if(/^\d{4}-\d{2}-\d{2}$/.test(text)){
   if(text<today) return 'overdue';
   if(text===today) return 'today';
   return 'upcoming';
  }
  const naive=/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(text);
  let instant,day;
  if(naive&&!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)){
   day=naive[1];
   instant=zonedTimeToUtc(day,naive[2].length===5?`${naive[2]}:00`:naive[2]);
  }else{
   const parsed=Date.parse(text);
   if(!Number.isFinite(parsed)) return 'undated';
   instant=new Date(parsed);
   day=chicagoDay(instant);
  }
  if(Number.isNaN(instant.getTime())) return 'undated';
  if(instant.getTime()<now.getTime()) return 'overdue';
  if(day===today) return 'today';
  if(day<today) return 'overdue';
  return 'upcoming';
 }
 function recordInstant(value){
  if(value==null||value==='') return NaN;
  if(typeof value==='number') return Number.isFinite(value)?(value<1e12?value*1000:value):NaN;
  if(typeof value==='object'){
   const seconds=value.seconds??value._seconds;
   if(Number.isFinite(Number(seconds))) return Number(seconds)*1000;
  }
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?parsed:NaN;
 }
 function truthyFlag(value){
  if(value===true||value===1) return true;
  const text=String(value??'').trim().toLowerCase();
  return text==='true'||text==='yes'||text==='y'||text==='1';
 }
 function completionInstant(value){
  if(value==null||value===false) return NaN;
  if(typeof value==='string'){
   const text=value.trim().toLowerCase();
   if(!text||['null','undefined','false','0'].includes(text)) return NaN;
  }
  return recordInstant(value);
 }
 // Read-only. A task is finished when any stored shape says so: a completed
 // status (any capitalization), a completed/done boolean, or a completion
 // timestamp under either completed_at or completedAt. Nothing here is written back.
 function taskIsCompleted(task){
  if(!task||typeof task!=='object') return false;
  if(isCompletedStatus(task.status)) return true;
  const status=String(task.status??'').trim().toLowerCase();
  if(['finished','closed'].includes(status)) return true;
  if(['completed','is_completed','isCompleted','is_complete','isComplete','done'].some(key=>truthyFlag(task[key]))) return true;
  return ['completed_at','completedAt','completed_on','completedOn','closed_at','closedAt'].some(key=>Number.isFinite(completionInstant(task[key])));
 }
 function taskIsOpen(task){
  if(!task||task._calendar) return false;
  if(taskIsCompleted(task)) return false;
  const status=String(task.status||'').trim().toLowerCase();
  if(['deleted','cancelled','canceled','archived'].includes(status)) return false;
  return status==='open';
 }
 function taskIsDeleted(task,state){
  if(!task) return true;
  if(task._deleted||task.deleted_at) return true;
  const deleted=state?.deleted?.tasks||{};
  if(Object.prototype.hasOwnProperty.call(deleted,String(task.id))) return true;
  const key=taskIdentityKey(task),deletedAt=key&&state?.task_deletions?.[key];
  if(!deletedAt) return false;
  const born=task.created_at?Date.parse(task.created_at):0;
  return !(born>Date.parse(deletedAt));
 }
 function taskHasLiveContact(task,contactIds){
  const id=Number(task?.contact_id||0);
  return Boolean(id&&contactIds.has(id));
 }
 function nextOpenMilestoneDay(transaction,now){
  const today=chicagoDay(now);
  const fields=['earnest_money_date','inspection_date','appraisal_date','financing_deadline','contingency_deadline','final_walkthrough_date','closing_date'];
  return fields.map(key=>dueDay(transaction?.[key])).filter(day=>day&&day>=today).sort()[0]||'';
 }
 function collapseDuplicateNurtureTasks(tasks=[],transactions=[],now=new Date()){
  const groups=new Map(),keep=new Set(),active=(transactions||[]).filter(item=>['under contract','contingent','delayed','pending'].includes(String(item.status||'').trim().toLowerCase())),automatic=task=>Boolean(task.action_plan_id||task.automation_key||/^Action plan:|^Automatic nurture/i.test(String(task.notes||'')));
  for(const task of tasks||[]){
   if(task._calendar||String(task.status||'').trim().toLowerCase()!=='open'||!task.contact_id||!automatic(task)){keep.add(task);continue}
   const transaction=active.find(item=>[item.buyer_id,item.co_buyer_id,item.seller_id,item.co_seller_id].map(Number).filter(Boolean).includes(Number(task.contact_id)));
   if(transaction&&nextOpenMilestoneDay(transaction,now)) continue;
   const key=`${Number(task.contact_id)}|${String(task.title||'').trim().toLowerCase()}`,group=groups.get(key)||[];
   group.push(task);groups.set(key,group);
  }
  for(const group of groups.values()){group.sort((a,b)=>String(b.due_at||'').localeCompare(String(a.due_at||''))||Number(b.id)-Number(a.id));keep.add(group[0])}
  return (tasks||[]).filter(task=>keep.has(task));
 }
 function actionableTasks(source,now=new Date()){
  const tasks=source?.tables?.tasks||source?.tasks||[],contacts=source?.tables?.contacts||source?.contacts||[],transactions=source?.tables?.transactions||source?.transactions||[];
  const contactIds=new Set(contacts.map(contact=>Number(contact.id)).filter(id=>Number.isFinite(id)&&id));
  const open=tasks.filter(task=>taskIsOpen(task)&&!taskIsDeleted(task,source)&&taskHasLiveContact(task,contactIds));
  return collapseDuplicateNurtureTasks(open,transactions,now);
 }
 function formatAttentionDay(value){
  const day=dueDay(value);
  if(!day) return '';
  const [year,month,date]=day.split('-').map(Number);
  return new Date(Date.UTC(year,month-1,date,12)).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 }
 function contactAttention(contact,source,now=new Date(),options={}){
  const empty={open:[],overdue:[],today:[],upcoming:[],undated:[],flags:[],summary:'',next:null};
  if(!contact) return empty;
  const open=actionableTasks(source,now).filter(task=>Number(task.contact_id)===Number(contact.id));
  const buckets=bucketTasks(open,now);
  const flags=[];
  const titleOf=task=>String(task?.title||'Task').trim()||'Task';
  if(buckets.overdue.length){
   const first=buckets.overdue[0],when=formatAttentionDay(first.due_at),title=titleOf(first);
   if(buckets.overdue.length===1&&/follow/i.test(title)) flags.push({kind:'overdue',text:`follow-up from ${when}`});
   else if(buckets.overdue.length===1) flags.push({kind:'overdue',text:`${title} · ${when}`});
   else flags.push({kind:'overdue',text:`${buckets.overdue.length} overdue, including ${title} on ${when}`});
  }
  if(buckets.today.length){
   const first=buckets.today[0];
   flags.push({kind:'today',text:buckets.today.length===1?`${titleOf(first)} · ${formatAttentionDay(first.due_at)}`:`${buckets.today.length} due today`});
  }
  const tasks=source?.tables?.tasks||source?.tasks||[];
  const storedDay=dueDay(contact.next_follow_up);
  const today=chicagoDay(now);
  const completedFollow=dueDay(contact.last_follow_up_completed_at);
  const related=storedDay?tasks.filter(task=>!task._calendar&&Number(task.contact_id)===Number(contact.id)&&dueDay(task.due_at)===storedDay):[];
  const storedStillOpen=Boolean(storedDay&&!(completedFollow&&storedDay<=completedFollow)&&(!related.length||related.some(task=>taskIsOpen(task)&&!taskIsDeleted(task,source))));
  const storedLive=Boolean(storedStillOpen&&storedDay<=today);
  const futureStored=Boolean(storedStillOpen&&storedDay>today);
  const storedLabel=storedLive?formatAttentionDay(contact.next_follow_up):'';
  if(storedLive&&!flags.some(flag=>flag.kind==='followup'||flag.text.includes(storedLabel))) flags.push({kind:'followup',text:`follow-up from ${storedLabel}`});
  if(!open.length&&!storedLive&&!futureStored&&options.expectsNextStep) flags.push({kind:'missing',text:'no next step set'});
  if(options.clientChange&&flags.length) flags.push({kind:'change',text:'client change'});
  const sorted=open.slice().sort((a,b)=>String(a.due_at||'9999').localeCompare(String(b.due_at||'9999'))||(Number(a.id)||0)-(Number(b.id)||0));
  const next=sorted[0]||(storedStillOpen?{id:`followup-${contact.id}`,contact_id:contact.id,title:'Follow-up',due_at:contact.next_follow_up,_followup:true}:null);
  return {open:sorted,overdue:buckets.overdue,today:buckets.today,upcoming:buckets.upcoming,undated:buckets.undated,flags,summary:flags.map(flag=>flag.text).join(' · '),next};
 }
 function bucketTasks(tasks,now=new Date()){
  const buckets={today:[],overdue:[],upcoming:[],undated:[]};
  for(const task of tasks||[]){const timing=taskTiming(task?.due_at,now);(buckets[timing]||buckets.undated).push(task)}
  const compare=(a,b)=>String(a.due_at||'').localeCompare(String(b.due_at||''))||String(a.title||'').localeCompare(String(b.title||''))||(Number(a.id)||0)-(Number(b.id)||0);
  for(const key of Object.keys(buckets)) buckets[key].sort(compare);
  return buckets;
 }
 function dueText(value){
  if(value==null||value==='') return '';
  if(value instanceof Date) return Number.isNaN(value.getTime())?'':value.toISOString();
  if(typeof value==='object'){
   if(typeof value.toDate==='function'){try{return value.toDate().toISOString()}catch{return ''}}
   const seconds=value.seconds??value._seconds;
   if(Number.isFinite(Number(seconds))) return new Date(Number(seconds)*1000).toISOString();
   return '';
  }
  return String(value).trim();
 }
 // A date with no clock is an all-day item. A clock is Chicago wall time:
 // "2026-12-09T10:00" stays 10:00, and an absolute timestamp is converted
 // from UTC onto the Chicago day instead of keeping the UTC date prefix.
 function calendarWhen(value){
  const text=dueText(value);
  if(!text) return {day:'',time:'',allDay:true};
  if(/^\d{4}-\d{2}-\d{2}$/.test(text)) return {day:text,time:'',allDay:true};
  const naive=/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  if(naive&&!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) return {day:naive[1],time:`${naive[2]}:${naive[3]}`,allDay:false};
  const parsed=Date.parse(text);
  if(!Number.isFinite(parsed)) return {day:'',time:'',allDay:true};
  const p=zonedParts(new Date(parsed),TASK_TIME_ZONE);
  return {day:`${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`,time:`${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}`,allDay:false};
 }
 function taskShowsOnCalendar(task,source){
  if(!task||task._calendar) return false;
  if(taskIsDeleted(task,source)) return false;
  const status=String(task.status||'').trim().toLowerCase();
  if(['deleted','cancelled','canceled','archived'].includes(status)) return false;
  if(status&&status!=='open'&&!isCompletedStatus(status)) return false;
  const contacts=source?.tables?.contacts||source?.contacts;
  if(Array.isArray(contacts)){
   const id=Number(task.contact_id||0);
   if(id){
    const live=new Set(contacts.map(contact=>Number(contact.id)).filter(n=>Number.isFinite(n)&&n));
    if(!live.has(id)) return false;
   }
  }
  return Boolean(calendarWhen(task.due_at).day);
 }
 function placeCalendarDay(items,{defaultStart=5,endHour=23}={}){
  const timed=[],allDay=[];
  for(const item of items||[]){
   const match=/^(\d{2}):(\d{2})$/.exec(String(item?.time||''));
   if(!match){allDay.push(item);continue}
   const start=Number(match[1])*60+Number(match[2]);
   let finish=start+60;
   const endMatch=/^(\d{2}):(\d{2})$/.exec(String(item.endTime||''));
   if(endMatch){const end=Number(endMatch[1])*60+Number(endMatch[2]);if(end>start)finish=end}
   timed.push({...item,startMinutes:start,endMinutes:Math.max(start+30,finish)});
  }
  const earliest=timed.reduce((hour,item)=>Math.min(hour,Math.floor(item.startMinutes/60)),defaultStart);
  return {timed,allDay,startHour:Math.min(defaultStart,earliest),endHour,count:(items||[]).length};
 }
 const api={canonicalize,canonicalSerialize,normalizeCloud,cloudPayload,hashView,needsCloudWrite,sameCloudState,taskIdentityKey,isCompletedStatus,rememberTaskDeletion,mergeCrm,reconcileTasks,cloudPayloadTooLarge,firestoreQuotaDay,addFirestoreUse,cloudErrorPolicy,automaticSyncBudget,repeatedContentWrites,listenRetryDelay,idleReadBudget,manifestChunkDiff,hashReport,splitCloudState,assembleCloudState,shortHash,legacyShortHash,HASH_VERSION:2,FIRESTORE_SAFE_BYTES,CLOUD_CHUNK_BYTES,CONTACT_ROLE_OPTIONS,calendarDay,normalizeContactRoles,roleIsSelected,contactRoleKey,onboardingAlreadySatisfied,shouldAdvanceLastContact,resolveSavedLastContact,resolveActivityLastContact,TASK_TIME_ZONE,chicagoDay,addCalendarDays,dueDay,taskTiming,recordInstant,taskIsCompleted,taskIsOpen,taskIsDeleted,collapseDuplicateNurtureTasks,actionableTasks,bucketTasks,formatAttentionDay,contactAttention,calendarWhen,taskShowsOnCalendar,placeCalendarDay};
 root.crmSyncLogic=api;
 if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
