const CACHE='eric-hepple-crm-v304',SHELL=['./','./index.html','./styles.css?v=112','./pdf.min.js?v=1','./pdf.worker.min.js','./mammoth.browser.min.js?v=1','./assistant-reasoning.js?v=5','./assistant-ai.js?v=4','./app.js?v=243','./transaction-buyers.js?v=3','./pipeline-values.js?v=3','./follow-up-link.js?v=3','./gmail-integration.js?v=17','./workspace-mcp.js?v=3','./sync-logic.js?v=13','./offline-store.js?v=101','./website-leads.js?v=4','./cloud-sync.js?v=78','./gemini-operator.js?v=6','./social-marketing.js?v=2','./marketing-package.js?v=1','./privacy.html','./terms.html','./data-deletion.html','./open-house.html','./open-house.js?v=40','./shared-document.html','./shared-document.js?v=1','./slideshow.html','./slideshow.css?v=39','./slideshow.js?v=56','./manifest.webmanifest','./icon.svg'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(event.request.method!=='GET'||url.pathname.startsWith('/api/'))return;if(url.pathname.includes('/slideshow-photo/')){event.respondWith(caches.open('listing-slideshow-photos-v2').then(cache=>cache.match(event.request)).then(response=>response||new Response('',{status:404})));return}const request=event.request.mode==='navigate'?new Request(event.request,{cache:'no-store'}):event.request;event.respondWith(fetch(request).then(response=>{const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));return response}).catch(()=>caches.match(event.request).then(r=>r||caches.match(new URL('./index.html',self.registration.scope).href))));});
self.addEventListener('push',event=>{let data={};try{data=event.data?.json()||{}}catch{data={body:event.data?.text()||''}}event.waitUntil(self.registration.showNotification(data.title||'Eric Hepple CRM',{body:data.body||'',icon:'./icon.svg',badge:'./icon.svg',tag:data.tag||'crm-alert',data:data.data||{url:'./'}}))});
self.addEventListener('notificationclick',event=>{event.notification.close();const target=new URL(event.notification.data?.url||'./',self.registration.scope).href;event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(clients=>{const existing=clients.find(client=>client.url.startsWith(self.registration.scope));if(existing){existing.focus();existing.postMessage({type:'OPEN_NOTIFICATION',data:event.notification.data||{}});return existing}return self.clients.openWindow(target)}))});

const CRM_DB='hearthstone-offline-crm',CRM_STORE='state',CRM_KEY='main';
function openCrmDb(){return new Promise((resolve,reject)=>{const request=indexedDB.open(CRM_DB,1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
async function readCrmState(){const db=await openCrmDb();return new Promise((resolve,reject)=>{const tx=db.transaction(CRM_STORE),request=tx.objectStore(CRM_STORE).get(CRM_KEY);request.onsuccess=()=>resolve(request.result||null);request.onerror=()=>reject(request.error);tx.oncomplete=()=>db.close()})}
async function writeCrmState(state){const db=await openCrmDb();return new Promise((resolve,reject)=>{const tx=db.transaction(CRM_STORE,'readwrite');tx.objectStore(CRM_STORE).put(state,CRM_KEY);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)})}
const ALERT_DB='hearthstone-alert-delivery',ALERT_STORE='delivered';
function openAlertDb(){return new Promise((resolve,reject)=>{const request=indexedDB.open(ALERT_DB,1);request.onupgradeneeded=()=>request.result.createObjectStore(ALERT_STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
async function backgroundAlertWasDelivered(id){const db=await openAlertDb();return new Promise((resolve,reject)=>{const tx=db.transaction(ALERT_STORE),request=tx.objectStore(ALERT_STORE).get(String(id));request.onsuccess=()=>resolve(Boolean(request.result));request.onerror=()=>reject(request.error);tx.oncomplete=()=>db.close()})}
async function markBackgroundAlertDelivered(id){const db=await openAlertDb();return new Promise((resolve,reject)=>{const tx=db.transaction(ALERT_STORE,'readwrite');tx.objectStore(ALERT_STORE).put(new Date().toISOString(),String(id));tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)})}
function backgroundTaskReminderAt(task){const due=new Date(task?.due_at),minutes=Number(task?.reminder_minutes||0);return !minutes||Number.isNaN(due.getTime())?null:new Date(due.getTime()-minutes*60000)}
function pendingTaskReminders(state,now){
 const notifications=state.tables.notifications||[],created=[];
 for(const task of state.tables.tasks||[]){if(task.status!=='open'||!task.due_at)continue;const reminderAt=backgroundTaskReminderAt(task);if(!reminderAt||now<reminderAt)continue;const source=`task-${task.id}-${String(task.due_at).replace(/[^0-9]/g,'')}-${Number(task.reminder_minutes)}`;if(notifications.some(entry=>entry.source_id===source))continue;const stamp=now.toISOString();created.push({id:Date.now()*1000+Math.floor(Math.random()*1000),type:'task_due',source_id:source,task_id:task.id,contact_id:task.contact_id||null,title:now>new Date(task.due_at)?'Overdue task':'Task reminder',message:`${task.title} · ${new Date(task.due_at).toLocaleString()}`,due_at:task.due_at,read:false,created_at:stamp,updated_at:stamp,_modified_at:stamp})}
 return created;
}
async function checkBackgroundAlerts(){
 const now=new Date();let state=await readCrmState();if(!state?.tables)return;
 if(pendingTaskReminders(state,now).length){
  for(let attempt=0;attempt<3;attempt++){
   state=await readCrmState();if(!state?.tables)return;
   const additions=pendingTaskReminders(state,now);if(!additions.length)break;
   state.tables.notifications=[...(state.tables.notifications||[]),...additions];
   state.modified_at=new Date().toISOString();
   const writtenAt=state.modified_at;
   await writeCrmState(state);
   const saved=await readCrmState();
   if(saved?.modified_at===writtenAt){state=saved;break}
  }
 }
 for(const item of state.tables.notifications||[]){if(item.read||item.due_at&&new Date(item.due_at)>now||await backgroundAlertWasDelivered(item.id))continue;const url=new URL('./',self.registration.scope);if(item.task_id){url.searchParams.set('openTask',item.task_id);url.hash='tasks'}else if(item.contact_id){url.searchParams.set('openContact',item.contact_id);url.hash='contacts'}await self.registration.showNotification(item.title||'Eric Hepple CRM',{body:item.message||'',icon:'./icon.svg',badge:'./icon.svg',tag:`crm-${item.id}`,data:{url:url.href,task_id:item.task_id||null,contact_id:item.contact_id||null}});await markBackgroundAlertDelivered(item.id)}
}
self.addEventListener('periodicsync',event=>{if(event.tag==='crm-alert-check')event.waitUntil(checkBackgroundAlerts())});
self.addEventListener('sync',event=>{if(event.tag==='crm-alert-check')event.waitUntil(checkBackgroundAlerts())});
