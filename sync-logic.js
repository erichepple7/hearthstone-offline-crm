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
  for(const table of Object.keys(value.tables)){
   if(Array.isArray(value.tables[table]))value.tables[table]=value.tables[table].slice().sort(compareRowIds);
  }
  delete value.device_id;
  delete value.modified_at;
  return value;
 }
 const FIRESTORE_SAFE_BYTES=1000000;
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
 function needsCloudWrite(localState,remoteState){
  return canonicalSerialize(cloudPayload(localState))!==canonicalSerialize(cloudPayload(remoteState||{}));
 }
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
    if(!old||b>=a)map.set(String(row.id),old?.data&&!row.data?{...row,data:old.data}:row);
   }
   const deleted=mergeStampMaps(current.deleted[table],incoming.deleted?.[table]);
   if(Object.keys(deleted).length||current.deleted[table]||incoming.deleted?.[table])current.deleted[table]=deleted;
   current.tables[table]=[...map.values()].filter(row=>!Object.prototype.hasOwnProperty.call(deleted,String(row.id)));
  }
  return reconcileTasks(current);
 }
 const api={canonicalize,canonicalSerialize,normalizeCloud,cloudPayload,needsCloudWrite,taskIdentityKey,isCompletedStatus,rememberTaskDeletion,mergeCrm,reconcileTasks,cloudPayloadTooLarge,firestoreQuotaDay,addFirestoreUse,cloudErrorPolicy,automaticSyncBudget,FIRESTORE_SAFE_BYTES};
 root.crmSyncLogic=api;
 if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
