const firebaseConfig={apiKey:'AIzaSyDJja4KxdCJ-GZ7lE_krRMoX7dF5RGtSKw',authDomain:'hearthstone-real-estate-crm.firebaseapp.com',projectId:'hearthstone-real-estate-crm',storageBucket:'hearthstone-real-estate-crm.firebasestorage.app',messagingSenderId:'694415647324',appId:'1:694415647324:web:f8bf3a1e9b529b0f1c3c99'};
window.crmFirebaseConfig=firebaseConfig;
const CRM_OWNER_EMAIL='erichepple7@gmail.com';
const CLOUD_DIRTY_KEY='crm_cloud_pending_changes',LEGACY_IMPORT_KEY='crm_legacy_folded_v1';
let cloudUser=null,cloudDocument=null,legacyDocument=null,cloudUnsubscribe=null,openHouseUnsubscribe=null,cloudWriteTimer=null,cloudRefreshTimer=null,applyingCloud=false,cloudFileUploadRunning=false,cloudSyncRunning=false,cloudSyncQueued=false,openHouseImportRunning=false,publicListingPublishRunning=false,syncEpoch=0,lastServerSnapshotAt=0;
function publicListingInfoUrl(listingId,address){const url=new URL('https://erichepple7.github.io/hearthstone-offline-crm/open-house.html');url.searchParams.set('listing',String(listingId||''));url.searchParams.set('address',address||'Property');url.searchParams.set('preview','1');return url.href}

function cloudSafe(source){return crmSyncLogic.cloudPayload(source)}
function publicFileMeta(listingId,document){return {key:`${listingId}-${document.id}`,id:String(document.id),filename:document.filename||'Property file',mime_type:document.mime_type||'application/octet-stream',chunks:Number(document.cloud_chunks||0),updated_at:document._modified_at||document.cloud_synced_at||document.created_at||''}}
function publicListingSafe(listing,source){const allowed=['id','address','mls','current_price','sold_price','bedrooms','bathrooms','square_feet','pool','area','subdivision','important_features','public_description','feature_highlights','hero_image_url','gallery_urls','virtual_tour_url','public_listing_url','flyer_url','public_documents','status'],value=Object.fromEntries(allowed.map(key=>[key,listing[key]??(key.endsWith('_urls')||['feature_highlights','public_documents'].includes(key)?[]:'')])),documents=(source.tables.listing_documents||[]).filter(document=>Number(document.listing_id)===Number(listing.id)&&document.cloud_file_id&&Number(document.cloud_chunks||0)>0),photoDocuments=documents.filter(document=>document.category==='Photo'&&String(document.mime_type||'').startsWith('image/')),selectedIds=new Set((listing.slideshow_photo_ids||[]).map(String)),selectedPhotos=selectedIds.size?photoDocuments.filter(document=>selectedIds.has(String(document.id))):photoDocuments,flyer=[...documents].filter(document=>document.category==='Property Flyer').sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')))[0],sharedDocuments=documents.filter(document=>document.is_public===true&&!['Photo','Property Flyer'].includes(document.category));value.public_photo_files=selectedPhotos.map(document=>publicFileMeta(listing.id,document));value.public_flyer_file=flyer?publicFileMeta(listing.id,flyer):null;value.public_document_files=sharedDocuments.map(document=>publicFileMeta(listing.id,document));return value}
const publicFileRef=(key,index)=>firebase.firestore().doc(`public_listing_files/${key}-${index}`);
async function publishPublicFile(document,meta){const snapshots=await Promise.all(Array.from({length:meta.chunks},(_,index)=>cloudFileRef(document.cloud_file_id,index).get()));if(snapshots.some(snapshot=>!snapshot.exists))throw Error(`The file ${document.filename||''} has not finished syncing.`);await Promise.all(snapshots.map((snapshot,index)=>publicFileRef(meta.key,index).set({data:snapshot.data()?.data||'',index,mime_type:meta.mime_type,updated_at:meta.updated_at}))) }
async function removePublicFile(meta){if(!meta?.key)return;await Promise.all(Array.from({length:Number(meta.chunks||0)},(_,index)=>publicFileRef(meta.key,index).delete()))}
async function publishPublicListings(source){if(publicListingPublishRunning||!cloudUser||!navigator.onLine)return;publicListingPublishRunning=true;try{for(const listing of source.tables.listings||[]){const ref=firebase.firestore().collection('public_listings').doc(String(listing.id)),value=publicListingSafe(listing,source),snapshot=await ref.get({source:'server'}),previous=snapshot.exists?snapshot.data():{},oldFiles=[...(previous.public_photo_files||[]),previous.public_flyer_file,...(previous.public_document_files||[])].filter(Boolean),newFiles=[...(value.public_photo_files||[]),value.public_flyer_file,...(value.public_document_files||[])].filter(Boolean),documents=source.tables.listing_documents||[];for(const meta of newFiles){const prior=oldFiles.find(file=>file.key===meta.key);if(prior&&JSON.stringify(prior)===JSON.stringify(meta))continue;const document=documents.find(item=>String(item.id)===String(meta.id));if(document)await publishPublicFile(document,meta)}if(!snapshot.exists||JSON.stringify(previous)!==JSON.stringify(value))await ref.set(value);for(const meta of oldFiles)if(!newFiles.some(file=>file.key===meta.key))await removePublicFile(meta)}}catch(error){console.error('Public listing publish:',error)}finally{publicListingPublishRunning=false}}
const cloudFileRef=(fileId,chunk)=>firebase.firestore().doc(`users/${cloudUser.uid}/crm/file-${fileId}-${chunk}`);
async function uploadCloudFile(document,data){if(!cloudUser||!data)throw Error('Sign in and connect to the internet before uploading this document.');const base64=String(data).split(',')[1]||'',chunkSize=600000,chunks=Math.ceil(base64.length/chunkSize),fileId=String(document.id);for(let index=0;index<chunks;index++)await cloudFileRef(fileId,index).set({data:base64.slice(index*chunkSize,(index+1)*chunkSize),index,updated_at:new Date().toISOString()});return {cloud_file_id:fileId,cloud_chunks:chunks,cloud_synced_at:new Date().toISOString()}}
async function fetchCloudFile(document){if(document.data)return document.data;if(!cloudUser||!document.cloud_file_id)throw Error('This document is not available on this device yet. Connect to the internet and tap Sync.');const snapshots=await Promise.all(Array.from({length:Number(document.cloud_chunks||0)},(_,index)=>cloudFileRef(document.cloud_file_id,index).get())),base64=snapshots.map(x=>x.data()?.data||'').join('');if(!base64)throw Error('The cloud document could not be downloaded.');return `data:${document.mime_type||'application/octet-stream'};base64,${base64}`}
async function deleteCloudFile(document){if(!cloudUser||!document?.cloud_file_id)return;await Promise.all(Array.from({length:Number(document.cloud_chunks||0)},(_,index)=>cloudFileRef(document.cloud_file_id,index).delete()))}
async function createSharedDocumentLink(file){if(!cloudUser||!navigator.onLine)throw Error('Connect to the internet and tap Sync before sending this document.');const buffer=new Uint8Array(await file.arrayBuffer());let binary='';for(let start=0;start<buffer.length;start+=32768)binary+=String.fromCharCode(...buffer.subarray(start,start+32768));const base64=btoa(binary),chunkSize=600000,chunks=Math.ceil(base64.length/chunkSize),key=`share-${crypto.randomUUID()}`,expiresAt=new Date(Date.now()+7*86400000).toISOString();for(let index=0;index<chunks;index++)await publicFileRef(key,index).set({data:base64.slice(index*chunkSize,(index+1)*chunkSize),index,mime_type:file.type||'application/octet-stream',filename:file.name||'CRM document',expires_at:expiresAt,shared_document:true});const url=new URL('https://erichepple7.github.io/hearthstone-offline-crm/shared-document.html');url.searchParams.set('key',key);url.searchParams.set('chunks',String(chunks));url.searchParams.set('name',file.name||'CRM document');url.searchParams.set('type',file.type||'application/octet-stream');return {url:url.href,expiresAt}}
async function syncPendingDocumentFiles(){if(cloudFileUploadRunning||!cloudUser||!navigator.onLine)return;cloudFileUploadRunning=true;try{const current=await read(),uploaded=[];for(const table of ['contact_documents','transaction_documents','listing_documents','task_documents','general_documents'])for(const document of current.tables[table]||[])if(document.data&&!document.cloud_file_id)uploaded.push({table,id:document.id,uploaded:await uploadCloudFile(document,document.data)});if(uploaded.length){await withCrmLock(async()=>{const fresh=await read();for(const item of uploaded){const row=(fresh.tables[item.table]||[]).find(entry=>String(entry.id)===String(item.id));if(row)Object.assign(row,item.uploaded,{_modified_at:new Date().toISOString()})}applyingCloud=true;try{await write(fresh)}finally{applyingCloud=false}});showSyncState('✓ Documents ready','synced');setTimeout(syncFromServer,0)}}catch(error){console.error(error);showSyncState('Document sync error','error')}finally{cloudFileUploadRunning=false}}
async function createDailyBackup(source){if(!cloudUser||!navigator.onLine)return;const day=localDateKey(),key=`crm-backup-${day}`,last=localStorage.getItem('crm_last_cloud_backup');if(last===day)return;await firebase.firestore().doc(`users/${cloudUser.uid}/crm/${key}`).set({created_at:new Date().toISOString(),state:cloudSafe(source)});localStorage.setItem('crm_last_cloud_backup',day)}
window.crmCloudFiles={uploadDocument:uploadCloudFile,fetchDocument:fetchCloudFile,deleteDocument:deleteCloudFile,createSharedDocumentLink};
function syncButton(){let button=document.querySelector('#cloudSyncBtn');if(!button){button=document.createElement('button');button.id='cloudSyncBtn';button.className='btn sync-button';document.querySelector('.avatar')?.before(button)}return button}
function showSyncState(label,kind=''){const button=syncButton();if(!button)return;button.textContent=label;button.dataset.state=kind;button.disabled=kind==='busy';if(kind==='error'&&cloudUser)button.onclick=()=>syncFromServer('manual')}
function showCloudError(error){const limited=error?.code==='resource-exhausted'||/quota exceeded/i.test(String(error?.message||'')),paused=error?.code==='aborted'||error?.code==='deadline-exceeded';showSyncState(limited?'Cloud limit reached — saved here':!navigator.onLine?'Offline — saved':paused?'Sync paused — tap to retry':'Sync error — tap to retry','error');const button=syncButton();if(button){button.disabled=false;button.title=limited?'Firebase’s daily cloud limit has been reached. Your changes are saved on this device and will sync after the limit resets.':'Tap to try syncing again. Changes stay on this device until then.'}}
async function signInForSync(){showSyncState('Signing in…','busy');const provider=new firebase.auth.GoogleAuthProvider();provider.setCustomParameters({login_hint:CRM_OWNER_EMAIL,prompt:'select_account'});try{await firebase.auth().signInWithPopup(provider)}catch(error){console.error(error);showSyncState('Try sign in again','error');alert('Google sign-in did not finish. Close any open Google sign-in window, then tap “Try sign in again.”')}}
function installSignInButton(){const button=syncButton();if(!button)return;button.disabled=false;button.textContent='Sign in to sync';button.dataset.state='signed-out';button.onclick=signInForSync}
async function refreshCloudUi(){
 // Cloud sync must never replace the screen the user is working on. The merged
 // records are saved locally and appear the next time the user opens a view.
 // Only the notification badge is safe to refresh in place.
 if(typeof refreshNotifications==='function')await refreshNotifications()
}
function syncStillCurrent(epoch){return epoch===syncEpoch}
let chainedSyncs=0;
function queueAnotherSync(){cloudSyncQueued=false;chainedSyncs++;if(chainedSyncs>5){showCloudError(Object.assign(new Error('Sync did not settle. Your changes are saved on this device.'),{code:'aborted'}));return}setTimeout(()=>syncFromServer('chain'),400)}
async function receiveCloud(snapshot){
 if(!cloudDocument||!snapshot)return;
 if(snapshot.metadata?.fromCache)return;
 if(cloudSyncRunning){cloudSyncQueued=true;return}
 lastServerSnapshotAt=Date.now();
 try{
  if(!snapshot.exists){showSyncState('Uploading CRM…','busy');setTimeout(()=>syncFromServer('snapshot'),0);return}
  const incoming=crmSyncLogic.normalizeCloud(snapshot.data()||{});
  const changed=await withCrmLock(async()=>{
   const reconciled=merge(await read(),incoming);
   applyingCloud=true;
   try{await write(reconciled)}finally{applyingCloud=false}
   return crmSyncLogic.needsCloudWrite(reconciled,incoming);
  });
  if(changed){showSyncState('Syncing…','busy');setTimeout(()=>syncFromServer('snapshot'),0)}
  else{localStorage.removeItem(CLOUD_DIRTY_KEY);showSyncState(navigator.onLine?'✓ Synced':'Offline — saved','synced')}
  await refreshCloudUi();
 }catch(error){console.error(error);showCloudError(error)}
}
async function runSyncBody(epoch){
 const pendingAtStart=localStorage.getItem(CLOUD_DIRTY_KEY);
 let localState=await read(),foldedLegacy=false;
 if(legacyDocument&&!localStorage.getItem(LEGACY_IMPORT_KEY)){
  const legacySnapshot=await legacyDocument.get({source:'server'});
  if(legacySnapshot.exists)localState=merge(localState,crmSyncLogic.normalizeCloud(legacySnapshot.data()));
  foldedLegacy=true;
 }
 if(!syncStillCurrent(epoch))return false;
 let wroteCloud=false;
 const serverMerged=await firebase.firestore().runTransaction(async transaction=>{
  const latestSnapshot=await transaction.get(cloudDocument);
  const latest=latestSnapshot.exists?crmSyncLogic.normalizeCloud(latestSnapshot.data()):{tables:{},deleted:{}};
  const reconciled=merge(copy(localState),latest);
  if(!latestSnapshot.exists||crmSyncLogic.needsCloudWrite(reconciled,latest)){transaction.set(cloudDocument,cloudSafe(reconciled));wroteCloud=true}
  return reconciled;
 });
 if(!syncStillCurrent(epoch))return false;
 const outcome=await withCrmLock(async()=>{
  const latestLocal=await read(),merged=merge(copy(serverMerged),latestLocal);
  const newerLocalWrite=localStorage.getItem(CLOUD_DIRTY_KEY)!==pendingAtStart;
  applyingCloud=true;
  try{await write(merged)}finally{applyingCloud=false}
  return {merged,followUp:newerLocalWrite||crmSyncLogic.needsCloudWrite(merged,serverMerged)};
 });
 if(!syncStillCurrent(epoch))return false;
 if(foldedLegacy)localStorage.setItem(LEGACY_IMPORT_KEY,new Date().toISOString());
 if(outcome.followUp){cloudSyncQueued=true;showSyncState('Syncing…','busy')}
 else{localStorage.removeItem(CLOUD_DIRTY_KEY);showSyncState(navigator.onLine?'✓ Synced':'Offline — saved','synced')}
 const lastPublish=Number(localStorage.getItem('crm_last_public_publish_at')||0);
 if(wroteCloud||Date.now()-lastPublish>6*60*60*1000){await publishPublicListings(outcome.merged);localStorage.setItem('crm_last_public_publish_at',String(Date.now()))}
 await refreshCloudUi();
 return true;
}
async function syncFromServer(source){
 if(source!=='chain'&&source!=='snapshot')chainedSyncs=0;
 if(!cloudDocument)return false;
 if(!navigator.onLine){showSyncState('Offline — saved','synced');return false}
 if(cloudSyncRunning){cloudSyncQueued=true;return false}
 const epoch=++syncEpoch;
 cloudSyncRunning=true;showSyncState('Checking cloud…','busy');
 const timer=setTimeout(()=>{if(!syncStillCurrent(epoch))return;syncEpoch++;cloudSyncRunning=false;showCloudError(Object.assign(new Error('Sync is taking too long. Your changes are saved on this device.'),{code:'deadline-exceeded'}));if(cloudSyncQueued)queueAnotherSync()},45000);
 try{
  const synced=await runSyncBody(epoch);
  if(!syncStillCurrent(epoch))return false;
  clearTimeout(timer);
  return synced;
 }catch(error){
  if(!syncStillCurrent(epoch))return false;
  clearTimeout(timer);
  console.error(error);
  const limited=error?.code==='resource-exhausted'||/quota exceeded/i.test(String(error?.message||''));
  if(limited)cloudSyncQueued=false;
  showCloudError(error);
  return false;
 }finally{
  if(syncStillCurrent(epoch)){clearTimeout(timer);cloudSyncRunning=false;if(cloudSyncQueued)queueAnotherSync();else chainedSyncs=0}
 }
}
async function importOpenHouseSubmissions(snapshot){if(openHouseImportRunning||snapshot.empty)return;openHouseImportRunning=true;try{for(const document of snapshot.docs){const lead=document.data(),current=await read(),email=String(lead.email||'').trim().toLowerCase(),phone=String(lead.phone||'').replace(/\D/g,''),existing=(current.tables.contacts||[]).find(c=>(email&&String(c.email||'').trim().toLowerCase()===email)||(phone&&String(c.phone||'').replace(/\D/g,'')===phone));const roles=String(lead.role||'Buyer').split(',').filter(x=>['Buyer','Seller'].includes(x));let contact;if(existing){contact=await localApi(`/contacts/${existing.id}`,{method:'PUT',body:JSON.stringify({...existing,roles:[...new Set([...(existing.roles||[]),...roles])],budget_min:Number(lead.budget_min||existing.budget_min||0),budget_max:Number(lead.budget_max||existing.budget_max||0),bedrooms:Number(lead.bedrooms||existing.bedrooms||0),pool:lead.pool||existing.pool||'',area:lead.area||existing.area||'',subdivision:lead.subdivision||existing.subdivision||'',important_feature:lead.important_feature||existing.important_feature||''})});const after=await read();for(const role of roles){const type=role.toLowerCase();if(!(after.tables.opportunities||[]).some(x=>x.contact_id===contact.id&&x.type===type&&x.status!=='closed'))await localApi('/opportunities',{method:'POST',body:JSON.stringify({contact_id:contact.id,type,stage:'New Lead',title:`${role} opportunity`,value:0,details:{},status:'active'})})}}else{contact=await localApi('/contacts',{method:'POST',body:JSON.stringify({first_name:lead.first_name,last_name:lead.last_name,phone:lead.phone,email:lead.email,preferred_contact:'Text',source:'Open House',roles,budget_min:Number(lead.budget_min||0),budget_max:Number(lead.budget_max||0),bedrooms:Number(lead.bedrooms||0),pool:lead.pool||'',area:lead.area||'',subdivision:lead.subdivision||'',important_feature:lead.important_feature||'',tags:['Open House Sign-in'],notes:[lead.timeframe&&`Timeframe: ${lead.timeframe}`,lead.agent_status&&`Working with agent: ${lead.agent_status}`,lead.preapproved&&`Financing: ${lead.preapproved}`,lead.listing_address&&`Visited: ${lead.listing_address}`].filter(Boolean).join('\n'),apply_plan:true})})}
if(lead.listing_id)contact=await localApi(`/contacts/${contact.id}`,{method:'PUT',body:JSON.stringify({...contact,source:'Open House',open_house_listing_id:Number(lead.listing_id)})});
await localApi('/activities',{method:'POST',body:JSON.stringify({contact_id:contact.id,type:'Note',direction:'Incoming',subject:`Open-house sign-in — ${lead.listing_address||'Property'}`,body:`Submitted from the open-house sign-in form. Timeframe: ${lead.timeframe||'Not provided'}.`,occurred_at:localDateKey(),listing_id:Number(lead.listing_id)||null,open_house_submission_id:document.id})});
const latest=await read();
const listingLink=publicListingInfoUrl(lead.listing_id,lead.listing_address),thankYouText=`Hi, this is Eric Hepple with Paradise Property Brokers Inc, thank you for stopping by my open house at ${lead.listing_address||'the property'}! What did you think of the property?\n\nHere are the property details, photos, slideshow, and flyer when available: ${listingLink}`;
const existingThankYou=(latest.tables.communication_drafts||[]).find(x=>x.contact_id===contact.id&&x.status==='draft'&&x.subject==='Open house thank you'&&(x.source_id===document.id||x.body===thankYouText));if(existingThankYou)await localApi(`/communication_drafts/${existingThankYou.id}`,{method:'PUT',body:JSON.stringify({...existingThankYou,body:thankYouText,source:'Open house sign-in',source_id:document.id})});else if(!(latest.tables.communication_drafts||[]).some(x=>x.source_id===document.id))await localApi('/communication_drafts',{method:'POST',body:JSON.stringify({contact_id:contact.id,channel:'Text',subject:'Open house thank you',body:thankYouText,status:'draft',source:'Open house sign-in',source_id:document.id})});
if(!(latest.tables.notifications||[]).some(x=>x.source_id===document.id))await localApi('/notifications',{method:'POST',body:JSON.stringify({type:'open_house_sign_in',source_id:document.id,contact_id:contact.id,title:`${lead.first_name} ${lead.last_name} signed in`,message:lead.listing_address||'Open house',action_label:'Text Thank You',action_phone:lead.phone||contact.phone||'',action_body:thankYouText,read:false})});
clearTimeout(cloudWriteTimer);while(cloudSyncRunning)await new Promise(resolve=>setTimeout(resolve,100));const synced=await syncFromServer();if(!synced)throw Error('The open-house check-in is saved on this device but has not finished syncing. It will remain pending and retry.');
await document.ref.update({imported:true,imported_at:firebase.firestore.FieldValue.serverTimestamp(),imported_by:cloudUser.uid,contact_id:contact.id});if(typeof refreshNotifications==='function')await refreshNotifications();if(typeof toast==='function')toast(`New open-house lead: ${lead.first_name} ${lead.last_name}`)}}catch(error){console.error(error);showSyncState('Lead import error','error')}finally{openHouseImportRunning=false}}
function watchOpenHouseSubmissions(){openHouseUnsubscribe?.();openHouseUnsubscribe=firebase.firestore().collection('open_house_submissions').where('imported','==',false).onSnapshot(importOpenHouseSubmissions,error=>console.error('Open-house intake:',error))}
function wireSyncButton(){const button=syncButton();if(!button||!cloudUser)return;button.disabled=false;button.onclick=()=>syncFromServer('manual');button.title='Check for updates from your other devices'}
function requestCloudRefresh(){if(!cloudUser||!navigator.onLine)return;if(localStorage.getItem(CLOUD_DIRTY_KEY)||Date.now()-lastServerSnapshotAt>120000)syncFromServer('refresh')}
async function connectCloud(user){if(user.email?.toLowerCase()!==CRM_OWNER_EMAIL){await firebase.auth().signOut();alert('This CRM is restricted to the owner’s Google account.');return}cloudUser=user;cloudDocument=firebase.firestore().doc(`users/${user.uid}/crm/main-v2`);legacyDocument=firebase.firestore().doc(`users/${user.uid}/crm/main`);showSyncState('Connecting…','busy');try{cloudUnsubscribe?.();cloudUnsubscribe=cloudDocument.onSnapshot(receiveCloud,error=>{console.error(error);showCloudError(error)});watchOpenHouseSubmissions();if(typeof watchWebsiteSubmissions==='function')watchWebsiteSubmissions()}finally{wireSyncButton()}const current=await read();createDailyBackup(current).catch(console.error);syncPendingDocumentFiles();syncFromServer('connect')}
async function initializeCloudSync(){if(!window.firebase){installSignInButton();showSyncState('Sync unavailable','error');return}try{firebase.initializeApp(firebaseConfig);try{await firebase.firestore().enablePersistence({synchronizeTabs:true})}catch(error){if(!['failed-precondition','unimplemented'].includes(error.code))console.warn(error)}await firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL);window.dispatchEvent(new CustomEvent('crm:firebase-ready'));firebase.auth().onAuthStateChanged(user=>user?connectCloud(user):installSignInButton())}catch(error){console.error(error);installSignInButton();showSyncState('Try sign in again','error')}}
document.addEventListener('crm:local-write',()=>{if(applyingCloud)return;localStorage.setItem(CLOUD_DIRTY_KEY,new Date().toISOString());if(!cloudDocument)return;clearTimeout(cloudWriteTimer);showSyncState(navigator.onLine?'Syncing…':'Offline — saved',navigator.onLine?'busy':'synced');cloudWriteTimer=setTimeout(async()=>{try{if(!navigator.onLine){showSyncState('Offline — saved','synced');return}await syncPendingDocumentFiles();await syncFromServer('edit');await createDailyBackup(await read())}catch(error){console.error(error);showCloudError(error)}},500)});
document.addEventListener('crm:document-delete',event=>deleteCloudFile(event.detail).catch(console.error));
window.addEventListener('online',()=>{if(cloudUser){showSyncState('Reconnecting…','busy');syncFromServer('online')}});
window.addEventListener('offline',()=>{if(cloudUser)showSyncState('Offline — saved','synced')});
window.addEventListener('pageshow',()=>requestCloudRefresh());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')requestCloudRefresh()});
cloudRefreshTimer=setInterval(requestCloudRefresh,600000);
window.addEventListener('DOMContentLoaded',initializeCloudSync);

