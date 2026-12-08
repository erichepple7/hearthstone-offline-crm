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
 function cloudPayload(source){
  const value=JSON.parse(JSON.stringify(source||{}));
  value.tables=value.tables||{};
  for(const table of DOCUMENT_TABLES)value.tables[table]=(value.tables[table]||[]).filter(row=>row&&row.cloud_file_id).map(row=>{const {data,...rest}=row;return rest});
  delete value.device_id;
  delete value.modified_at;
  return value;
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
 const api={canonicalize,canonicalSerialize,normalizeCloud,cloudPayload,needsCloudWrite,taskIdentityKey,isCompletedStatus,rememberTaskDeletion,mergeCrm,reconcileTasks};
 root.crmSyncLogic=api;
 if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
