const firebaseConfig={apiKey:'AIzaSyDJja4KxdCJ-GZ7lE_krRMoX7dF5RGtSKw',authDomain:'hearthstone-real-estate-crm.firebaseapp.com',projectId:'hearthstone-real-estate-crm',storageBucket:'hearthstone-real-estate-crm.firebasestorage.app',messagingSenderId:'694415647324',appId:'1:694415647324:web:f8bf3a1e9b529b0f1c3c99'};
window.crmFirebaseConfig=firebaseConfig;
const CRM_OWNER_EMAIL='erichepple7@gmail.com';
const CLOUD_DIRTY_KEY='crm_cloud_pending_changes',LEGACY_IMPORT_KEY='crm_legacy_folded_v1',V2_IMPORT_KEY='crm_main_v2_folded_v1',PUBLIC_PUBLISH_KEY='crm_public_publish_v2',USAGE_KEY='crm_firestore_usage_day';
let cloudUser=null,cloudDocument=null,legacyDocument=null,v2Document=null,cloudUnsubscribe=null,openHouseUnsubscribe=null,cloudWriteTimer=null,cloudRefreshTimer=null,applyingCloud=false,cloudFileUploadRunning=false,cloudSyncRunning=false,cloudSyncQueued=false,openHouseImportRunning=false,publicListingPublishRunning=false,publicPublishPending=false,syncEpoch=0,lastServerSnapshotAt=0;
let syncBlockedUntil=0,syncBlockKind='',syncBlockLabel='',syncRetryTimer=null,pauseAttempts={quota:0,rejected:0,transient:0,loop:0},lastPushedHash='',lastManualAttemptAt=0,automaticAttempts=[],chainedSyncs=0,remoteChunkBodies=new Map(),remoteHashes={};
let firestoreUsage={day:'',reads:0,writes:0,deletes:0,session:{reads:0,writes:0,deletes:0}};
function publicListingInfoUrl(listingId,address){const url=new URL('https://erichepple7.github.io/hearthstone-offline-crm/open-house.html');url.searchParams.set('listing',String(listingId||''));url.searchParams.set('address',address||'Property');url.searchParams.set('preview','1');return url.href}

function cloudSafe(source){return crmSyncLogic.cloudPayload(source)}
function publicFileMeta(listingId,document){return {key:`${listingId}-${document.id}`,id:String(document.id),filename:document.filename||'Property file',mime_type:document.mime_type||'application/octet-stream',chunks:Number(document.cloud_chunks||0),updated_at:document._modified_at||document.cloud_synced_at||document.created_at||''}}
function publicListingSafe(listing,source){const allowed=['id','address','mls','current_price','sold_price','bedrooms','bathrooms','square_feet','pool','area','subdivision','important_features','public_description','feature_highlights','hero_image_url','gallery_urls','virtual_tour_url','public_listing_url','flyer_url','public_documents','status'],value=Object.fromEntries(allowed.map(key=>[key,listing[key]??(key.endsWith('_urls')||['feature_highlights','public_documents'].includes(key)?[]:'')])),documents=(source.tables.listing_documents||[]).filter(document=>Number(document.listing_id)===Number(listing.id)&&document.cloud_file_id&&Number(document.cloud_chunks||0)>0),photoDocuments=documents.filter(document=>document.category==='Photo'&&String(document.mime_type||'').startsWith('image/')),selectedIds=new Set((listing.slideshow_photo_ids||[]).map(String)),selectedPhotos=selectedIds.size?photoDocuments.filter(document=>selectedIds.has(String(document.id))):photoDocuments,flyer=[...documents].filter(document=>document.category==='Property Flyer').sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')))[0],sharedDocuments=documents.filter(document=>document.is_public===true&&!['Photo','Property Flyer'].includes(document.category));value.public_photo_files=selectedPhotos.map(document=>publicFileMeta(listing.id,document));value.public_flyer_file=flyer?publicFileMeta(listing.id,flyer):null;value.public_document_files=sharedDocuments.map(document=>publicFileMeta(listing.id,document));return value}
function listingPublicFiles(value){return [...(value?.public_photo_files||[]),value?.public_flyer_file,...(value?.public_document_files||[])].filter(Boolean)}
const publicFileRef=(key,index)=>firebase.firestore().doc(`public_listing_files/${key}-${index}`);
function usageSentence(){const session=firestoreUsage.session||{reads:0,writes:0};return `Session ${session.reads} reads, ${session.writes} writes. Today ${firestoreUsage.reads||0} reads, ${firestoreUsage.writes||0} writes.`}
function loadUsage(){try{const saved=JSON.parse(localStorage.getItem(USAGE_KEY)||'null'),day=crmSyncLogic.firestoreQuotaDay();firestoreUsage=saved?.day===day?{day,reads:Number(saved.reads||0),writes:Number(saved.writes||0),deletes:Number(saved.deletes||0),session:{reads:0,writes:0,deletes:0}}:{day,reads:0,writes:0,deletes:0,session:{reads:0,writes:0,deletes:0}}}catch{firestoreUsage={day:crmSyncLogic.firestoreQuotaDay(),reads:0,writes:0,deletes:0,session:{reads:0,writes:0,deletes:0}}}window.crmFirestoreUsage=firestoreUsage}
function noteUse(kind,count=1,reason=''){if(!count)return;firestoreUsage=crmSyncLogic.addFirestoreUse(firestoreUsage,kind,count,crmSyncLogic.firestoreQuotaDay());window.crmFirestoreUsage=firestoreUsage;try{localStorage.setItem(USAGE_KEY,JSON.stringify({day:firestoreUsage.day,reads:firestoreUsage.reads,writes:firestoreUsage.writes,deletes:firestoreUsage.deletes}))}catch{}const button=document.querySelector('#cloudSyncBtn');if(button){button.dataset.reads=String(firestoreUsage.session.reads);button.dataset.writes=String(firestoreUsage.session.writes);button.dataset.todayReads=String(firestoreUsage.reads);button.dataset.todayWrites=String(firestoreUsage.writes);button.title=statusTitle()}if(reason)console.info(`[crm-sync] ${reason}. ${usageSentence()}`)}
function noteQuery(snapshot){if(!snapshot||snapshot.metadata?.fromCache)return;const changes=typeof snapshot.docChanges==='function'?snapshot.docChanges():[];noteUse('reads',changes.length||Math.max(snapshot.size||0,1))}
function syncBlocked(){return Date.now()<syncBlockedUntil}
function retryClock(){return syncBlockedUntil>Date.now()?new Date(syncBlockedUntil).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''}
function statusTitle(){const usage=usageSentence(),when=retryClock()?` Next automatic retry ${retryClock()}.`:'';if(syncBlockKind==='quota')return `Firebase’s daily cloud limit has been reached. Changes stay on this device and sync after the pause.${when} Tap to retry once. ${usage}`;if(syncBlockKind==='rejected')return `The cloud rejected the sync request, so automatic retries are paused. Changes stay on this device.${when} Tap to retry. ${usage}`;if(syncBlockKind==='loop')return `Sync was repeating, so it paused to protect the daily cloud limit. Changes stay on this device.${when} ${usage}`;if(syncBlockKind==='transient')return `Sync hit a temporary cloud error. Changes stay on this device.${when} ${usage}`;return usage}
function pauseListeners(){cloudUnsubscribe?.();cloudUnsubscribe=null;openHouseUnsubscribe?.();openHouseUnsubscribe=null;window.crmWebsiteIntake?.stop?.()}
function resumeListeners(){if(!cloudUser||!cloudDocument||syncBlocked())return;if(!cloudUnsubscribe)cloudUnsubscribe=cloudDocument.onSnapshot(receiveCloud,onRemoteError);if(!openHouseUnsubscribe)watchOpenHouseSubmissions();window.crmWebsiteIntake?.watch?.()}
function enterPause(policy){cloudSyncQueued=false;syncBlockedUntil=Date.now()+policy.retryMs;syncBlockKind=policy.kind;syncBlockLabel=policy.label;if(policy.stopListeners)pauseListeners();showSyncState(policy.label,'error');clearTimeout(syncRetryTimer);const retryAt=syncBlockedUntil;syncRetryTimer=setTimeout(()=>{if(Date.now()<retryAt)return;syncBlockedUntil=0;syncBlockKind='';if(!navigator.onLine){showSyncState('Offline — saved','synced');return}resumeListeners();syncFromServer('backoff')},policy.retryMs);console.info(`[crm-sync] paused (${policy.kind}) until ${new Date(syncBlockedUntil).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}. ${usageSentence()}`)}
function pauseForCloudError(error){const first=crmSyncLogic.cloudErrorPolicy(error,1);pauseAttempts[first.kind]=(pauseAttempts[first.kind]||0)+1;enterPause(crmSyncLogic.cloudErrorPolicy(error,pauseAttempts[first.kind]));console.error('[crm-sync]',error)}
function listenIsFlaky(error){const code=String(error?.code||'').toLowerCase(),message=String(error?.message||'');return ['unavailable','cancelled','aborted','deadline-exceeded','internal'].includes(code)||/network|proxy|ping|transport|failed to fetch|quic|http2/i.test(message)}
let listenRetryTimer=null;
function onRemoteError(error){console.error(error);if(!listenIsFlaky(error)){pauseForCloudError(error);return}cloudUnsubscribe?.();cloudUnsubscribe=null;if(syncBlocked())return;clearTimeout(listenRetryTimer);listenRetryTimer=setTimeout(()=>{if(!syncBlocked())resumeListeners()},1500)}
function tripAutomaticBudget(){const budget=crmSyncLogic.automaticSyncBudget(automaticAttempts,Date.now());automaticAttempts=budget.stamps;if(!budget.tripped)return false;automaticAttempts=[];enterPause({kind:'loop',retryMs:5*60*1000,label:'Sync paused — saved here',stopListeners:true});console.error('[crm-sync] Paused because sync was repeating. This protects the daily Firestore quota.');return true}
window.crmNoteFirestoreUse=noteUse;
window.crmSyncBlocked=syncBlocked;
window.crmPauseForCloudError=pauseForCloudError;
loadUsage();
async function publishPublicFile(document,meta){const snapshots=await Promise.all(Array.from({length:meta.chunks},(_,index)=>cloudFileRef(document.cloud_file_id,index).get()));noteUse('reads',snapshots.length);if(snapshots.some(snapshot=>!snapshot.exists))throw Error(`The file ${document.filename||''} has not finished syncing.`);await Promise.all(snapshots.map((snapshot,index)=>publicFileRef(meta.key,index).set({data:snapshot.data()?.data||'',index,mime_type:meta.mime_type,updated_at:meta.updated_at})));noteUse('writes',snapshots.length)}
async function removePublicFile(meta){if(!meta?.key)return;const chunks=Number(meta.chunks||0);await Promise.all(Array.from({length:chunks},(_,index)=>publicFileRef(meta.key,index).delete()));if(chunks)noteUse('deletes',chunks)}
function readPublishMemory(){try{return JSON.parse(localStorage.getItem(PUBLIC_PUBLISH_KEY)||'{}')}catch{return {}}}
function fileMemory(files){return (files||[]).map(file=>({key:file.key,id:file.id,filename:file.filename,mime_type:file.mime_type,chunks:file.chunks,updated_at:file.updated_at}))}
async function publishPublicListings(source){if(publicListingPublishRunning||!cloudUser||!navigator.onLine||syncBlocked())return;publicListingPublishRunning=true;try{const memory=readPublishMemory(),seen=new Set();for(const listing of source.tables.listings||[]){const id=String(listing.id),value=publicListingSafe(listing,source),hash=crmSyncLogic.canonicalSerialize(value),remembered=memory[id],newFiles=listingPublicFiles(value);seen.add(id);if(remembered?.hash===hash)continue;let previousFiles=remembered?.files||[];if(!remembered){const snapshot=await firebase.firestore().collection('public_listings').doc(id).get();noteUse('reads',1);const previous=snapshot.exists?snapshot.data():null;if(previous&&crmSyncLogic.canonicalSerialize(previous)===hash){memory[id]={hash,files:fileMemory(newFiles)};continue}previousFiles=previous?listingPublicFiles(previous):[]}const documents=source.tables.listing_documents||[];for(const meta of newFiles){const prior=previousFiles.find(file=>file.key===meta.key);if(prior&&crmSyncLogic.canonicalSerialize(prior)===crmSyncLogic.canonicalSerialize(meta))continue;const document=documents.find(item=>String(item.id)===String(meta.id));if(document)await publishPublicFile(document,meta)}await firebase.firestore().collection('public_listings').doc(id).set(value);noteUse('writes',1,'public listing');for(const meta of previousFiles)if(!newFiles.some(file=>file.key===meta.key))await removePublicFile(meta);memory[id]={hash,files:fileMemory(newFiles)}}for(const id of Object.keys(memory)){if(seen.has(id))continue;await firebase.firestore().collection('public_listings').doc(id).delete();noteUse('deletes',1);for(const meta of memory[id]?.files||[])await removePublicFile(meta);delete memory[id]}localStorage.setItem(PUBLIC_PUBLISH_KEY,JSON.stringify(memory));localStorage.setItem('crm_last_public_publish_at',String(Date.now()));publicPublishPending=false}catch(error){console.error('Public listing publish:',error);publicPublishPending=true;const policy=crmSyncLogic.cloudErrorPolicy(error,1);if(policy.kind==='quota'||policy.kind==='rejected')pauseForCloudError(error)}finally{publicListingPublishRunning=false}}
const cloudFileRef=(fileId,chunk)=>firebase.firestore().doc(`users/${cloudUser.uid}/crm/file-${fileId}-${chunk}`);
async function uploadCloudFile(document,data){if(!cloudUser||!data)throw Error('Sign in and connect to the internet before uploading this document.');const base64=String(data).split(',')[1]||'',chunkSize=600000,chunks=Math.ceil(base64.length/chunkSize),fileId=String(document.id);for(let index=0;index<chunks;index++)await cloudFileRef(fileId,index).set({data:base64.slice(index*chunkSize,(index+1)*chunkSize),index,updated_at:new Date().toISOString()});if(chunks)noteUse('writes',chunks,'document upload');return {cloud_file_id:fileId,cloud_chunks:chunks,cloud_synced_at:new Date().toISOString()}}
async function fetchCloudFile(document){if(document.data)return document.data;if(!cloudUser||!document.cloud_file_id)throw Error('This document is not available on this device yet. Connect to the internet and tap Sync.');const snapshots=await Promise.all(Array.from({length:Number(document.cloud_chunks||0)},(_,index)=>cloudFileRef(document.cloud_file_id,index).get()));noteUse('reads',snapshots.length,'document download');const base64=snapshots.map(x=>x.data()?.data||'').join('');if(!base64)throw Error('The cloud document could not be downloaded.');return `data:${document.mime_type||'application/octet-stream'};base64,${base64}`}
async function deleteCloudFile(document){if(!cloudUser||!document?.cloud_file_id)return;const chunks=Number(document.cloud_chunks||0);await Promise.all(Array.from({length:chunks},(_,index)=>cloudFileRef(document.cloud_file_id,index).delete()));if(chunks)noteUse('deletes',chunks,'document delete')}
async function createSharedDocumentLink(file){if(!cloudUser||!navigator.onLine)throw Error('Connect to the internet and tap Sync before sending this document.');const buffer=new Uint8Array(await file.arrayBuffer());let binary='';for(let start=0;start<buffer.length;start+=32768)binary+=String.fromCharCode(...buffer.subarray(start,start+32768));const base64=btoa(binary),chunkSize=600000,chunks=Math.ceil(base64.length/chunkSize),key=`share-${crypto.randomUUID()}`,expiresAt=new Date(Date.now()+7*86400000).toISOString();for(let index=0;index<chunks;index++)await publicFileRef(key,index).set({data:base64.slice(index*chunkSize,(index+1)*chunkSize),index,mime_type:file.type||'application/octet-stream',filename:file.name||'CRM document',expires_at:expiresAt,shared_document:true});if(chunks)noteUse('writes',chunks,'shared link');const url=new URL('https://erichepple7.github.io/hearthstone-offline-crm/shared-document.html');url.searchParams.set('key',key);url.searchParams.set('chunks',String(chunks));url.searchParams.set('name',file.name||'CRM document');url.searchParams.set('type',file.type||'application/octet-stream');return {url:url.href,expiresAt}}
async function syncPendingDocumentFiles(){if(cloudFileUploadRunning||!cloudUser||!navigator.onLine||syncBlocked())return;cloudFileUploadRunning=true;try{const current=await read(),uploaded=[];for(const table of ['contact_documents','transaction_documents','listing_documents','task_documents','general_documents'])for(const document of current.tables[table]||[])if(document.data&&!document.cloud_file_id)uploaded.push({table,id:document.id,uploaded:await uploadCloudFile(document,document.data)});if(uploaded.length){await withCrmLock(async()=>{const fresh=await read();for(const item of uploaded){const row=(fresh.tables[item.table]||[]).find(entry=>String(entry.id)===String(item.id));if(row)Object.assign(row,item.uploaded,{_modified_at:new Date().toISOString()})}applyingCloud=true;try{await write(fresh)}finally{applyingCloud=false}});showSyncState('✓ Documents ready','synced');setTimeout(()=>syncFromServer('documents'),0)}}catch(error){console.error(error);const policy=crmSyncLogic.cloudErrorPolicy(error,1);if(policy.kind==='quota'||policy.kind==='rejected')pauseForCloudError(error);else showSyncState('Document sync error','error')}finally{cloudFileUploadRunning=false}}
async function createDailyBackup(source){if(!cloudUser||!navigator.onLine||syncBlocked())return;const day=localDateKey(),last=localStorage.getItem('crm_last_cloud_backup');if(last===day)return;const pieces=crmSyncLogic.splitCloudState(cloudSafe(source)),hashes={};for(const piece of pieces){hashes[piece.id]=piece.hash;await firebase.firestore().doc(`users/${cloudUser.uid}/crm/bak-${day}-${piece.id}`).set({body:piece.body})}if(pieces.length)noteUse('writes',pieces.length);await firebase.firestore().doc(`users/${cloudUser.uid}/crm/bak-${day}-manifest`).set({format:3,created_at:new Date().toISOString(),chunks:hashes});noteUse('writes',1,'daily backup');localStorage.setItem('crm_last_cloud_backup',day)}
window.crmCloudFiles={uploadDocument:uploadCloudFile,fetchDocument:fetchCloudFile,deleteDocument:deleteCloudFile,createSharedDocumentLink};
function syncButton(){let button=document.querySelector('#cloudSyncBtn');if(!button){button=document.createElement('button');button.id='cloudSyncBtn';button.className='btn sync-button';document.querySelector('.avatar')?.before(button)}return button}
function showSyncState(label,kind=''){const button=syncButton();if(!button)return;button.textContent=label;button.dataset.state=kind;button.disabled=kind==='busy';button.title=statusTitle();button.dataset.reads=String(firestoreUsage.session.reads);button.dataset.writes=String(firestoreUsage.session.writes);button.dataset.todayReads=String(firestoreUsage.reads);button.dataset.todayWrites=String(firestoreUsage.writes);if(cloudUser)button.onclick=()=>syncFromServer('manual')}
function showPausedState(){showSyncState(syncBlockLabel||'Sync paused — saved here','error')}
async function signInForSync(){showSyncState('Signing in…','busy');const provider=new firebase.auth.GoogleAuthProvider();provider.setCustomParameters({login_hint:CRM_OWNER_EMAIL,prompt:'select_account'});try{await firebase.auth().signInWithPopup(provider)}catch(error){console.error(error);showSyncState('Try sign in again','error');alert('Google sign-in did not finish. Close any open Google sign-in window, then tap “Try sign in again.”')}}
function installSignInButton(){const button=syncButton();if(!button)return;button.disabled=false;button.textContent='Sign in to sync';button.dataset.state='signed-out';button.onclick=signInForSync}
async function refreshCloudUi(){
 // Cloud sync must never replace the screen the user is working on. The merged
 // records are saved locally and appear the next time the user opens a view.
 // Only the notification badge is safe to refresh in place.
 if(typeof refreshNotifications==='function')await refreshNotifications()
}
function syncStillCurrent(epoch){return epoch===syncEpoch}
function queueAnotherSync(){cloudSyncQueued=false;setTimeout(()=>syncFromServer('chain'),400)}
function chunkDoc(id){return firebase.firestore().doc(`users/${cloudUser.uid}/crm/part-${id}`)}
function chunkRecords(){return [...remoteChunkBodies.entries()].map(([id,body])=>({id,body}))}
async function ensureChunks(hashes){
 const next=new Map(),missing=[];
 for(const [id,hash] of Object.entries(hashes||{})){
  if(remoteHashes[id]===hash&&remoteChunkBodies.has(id))next.set(id,remoteChunkBodies.get(id));
  else missing.push(id);
 }
 const absent=[];
 await Promise.all(missing.map(async id=>{const snap=await chunkDoc(id).get();noteUse('reads',1);if(snap.exists&&snap.data())next.set(id,snap.data().body);else absent.push(id)}));
 const accepted={};
 for(const [id,hash] of Object.entries(hashes||{}))if(next.has(id))accepted[id]=hash;
 remoteChunkBodies=next;remoteHashes=accepted;return absent;
}
async function receiveCloud(snapshot){
 if(!cloudDocument||!snapshot)return;
 if(snapshot.metadata?.fromCache||snapshot.metadata?.hasPendingWrites)return;
 lastServerSnapshotAt=Date.now();
 if(syncBlocked())return;
 try{
  if(!snapshot.exists){if(lastPushedHash||Object.keys(remoteHashes).length||cloudSyncRunning)return;showSyncState('Uploading CRM…','busy');setTimeout(()=>syncFromServer('snapshot'),0);return}
  noteUse('reads',1);
  const hashes=snapshot.data()?.chunks||{},incomingCanonical=crmSyncLogic.canonicalSerialize(hashes);
  if(incomingCanonical&&(incomingCanonical===lastPushedHash||incomingCanonical===crmSyncLogic.canonicalSerialize(remoteHashes))){if(!cloudSyncRunning&&!localStorage.getItem(CLOUD_DIRTY_KEY))showSyncState(navigator.onLine?'✓ Synced':'Offline — saved','synced');return}
  if(cloudSyncRunning){cloudSyncQueued=true;return}
  await ensureChunks(hashes);
  const incoming=crmSyncLogic.assembleCloudState(chunkRecords());
  const changed=await withCrmLock(async()=>{
   const reconciled=merge(await read(),incoming);
   applyingCloud=true;
   try{await write(reconciled)}finally{applyingCloud=false}
   return crmSyncLogic.needsCloudWrite(reconciled,incoming);
  });
  if(changed){showSyncState('Syncing…','busy');setTimeout(()=>syncFromServer('snapshot'),0)}
  else{localStorage.removeItem(CLOUD_DIRTY_KEY);showSyncState(navigator.onLine?'✓ Synced':'Offline — saved','synced')}
  await refreshCloudUi();
 }catch(error){console.error(error);pauseForCloudError(error)}
}
async function runSyncBody(epoch){
 const pendingAtStart=localStorage.getItem(CLOUD_DIRTY_KEY);
 let localState=await read(),foldedLegacy=false,foldedV2=false;
 if(legacyDocument&&!localStorage.getItem(LEGACY_IMPORT_KEY)){
  const legacySnapshot=await legacyDocument.get();
  noteUse('reads',1,'legacy import');
  if(legacySnapshot.exists)localState=merge(localState,crmSyncLogic.normalizeCloud(legacySnapshot.data()));
  foldedLegacy=true;
 }
 if(v2Document&&!localStorage.getItem(V2_IMPORT_KEY)){
  const previous=await v2Document.get();
  noteUse('reads',1,'previous cloud copy');
  if(previous.exists)localState=merge(localState,crmSyncLogic.normalizeCloud(previous.data()));
  foldedV2=true;
 }
 if(!syncStillCurrent(epoch))return false;
 const manifestSnap=await cloudDocument.get();
 noteUse('reads',1);
 const freshHashes=manifestSnap.exists?(manifestSnap.data()?.chunks||{}):{};
 const absent=await ensureChunks(freshHashes);
 if(!syncStillCurrent(epoch))return false;
 const reconciled=merge(copy(localState),crmSyncLogic.assembleCloudState(chunkRecords()));
 applyingCloud=true;try{await write(copy(reconciled))}finally{applyingCloud=false}
 const payload=cloudSafe(reconciled),contentHash=crmSyncLogic.shortHash(payload);
 const pieces=crmSyncLogic.splitCloudState(payload);
 const ourHashes=Object.fromEntries(pieces.map(piece=>[piece.id,piece.hash]));
 const remoteContent=manifestSnap.exists?manifestSnap.data()?.content:'';
 const contentMatches=Boolean(remoteContent&&remoteContent===contentHash);
 if(contentMatches){lastPushedHash=crmSyncLogic.canonicalSerialize(freshHashes);remoteHashes={...freshHashes}}
 const toWrite=contentMatches?[]:pieces.filter(piece=>freshHashes[piece.id]!==piece.hash);
 const toRemove=contentMatches?[]:[...new Set([...Object.keys(freshHashes).filter(id=>Object.prototype.hasOwnProperty.call(remoteHashes,id)&&!ourHashes[id]),...absent])];
 let wroteCloud=!contentMatches&&(toWrite.length>0||toRemove.length>0||crmSyncLogic.canonicalSerialize(ourHashes)!==crmSyncLogic.canonicalSerialize(freshHashes));
 function rememberPieces(nextPieces,nextHashes){remoteChunkBodies=new Map(nextPieces.map(piece=>[piece.id,piece.body]));remoteHashes={...nextHashes};lastPushedHash=crmSyncLogic.canonicalSerialize(nextHashes)}
 if(!wroteCloud)lastPushedHash=crmSyncLogic.canonicalSerialize(freshHashes&&remoteContent===contentHash?freshHashes:ourHashes);
 else if(!manifestSnap.exists){
  for(const piece of pieces){if(freshHashes[piece.id]===piece.hash)continue;const doc={body:piece.body};if(crmSyncLogic.cloudPayloadTooLarge(doc))throw Object.assign(new Error('One CRM record is too large to save in the cloud.'),{code:'invalid-argument',tooBig:true});await chunkDoc(piece.id).set(doc)}
  if(pieces.length)noteUse('writes',pieces.filter(piece=>freshHashes[piece.id]!==piece.hash).length,'crm save');
  lastPushedHash=crmSyncLogic.canonicalSerialize(ourHashes);
  await cloudDocument.set({format:3,chunks:ourHashes,content:contentHash});
  noteUse('writes',1,'crm manifest');
  rememberPieces(pieces,ourHashes);
  console.info(`[crm-sync] saved ${pieces.length} cloud parts (${pieces.length} updated). ${usageSentence()}`);
 }else{
  let committed=null;
  await firebase.firestore().runTransaction(async transaction=>{
   const latest=await transaction.get(cloudDocument);
   noteUse('reads',1);
   const base=latest.exists?(latest.data()?.chunks||{}):{};
   const freshBodies=new Map(remoteChunkBodies);
   for(const id of new Set([...toWrite.map(piece=>piece.id),...Object.keys(base).filter(id=>base[id]!==freshHashes[id])])){
    const snap=await transaction.get(chunkDoc(id));
    noteUse('reads',1);
    if(snap.exists&&snap.data())freshBodies.set(id,snap.data().body);else freshBodies.delete(id);
   }
   const again=merge(copy(localState),crmSyncLogic.assembleCloudState([...freshBodies.entries()].map(([id,body])=>({id,body}))));
   const nextPieces=crmSyncLogic.splitCloudState(cloudSafe(again));
   const nextHashes=Object.fromEntries(nextPieces.map(piece=>[piece.id,piece.hash]));
   let writes=0;
   for(const piece of nextPieces){
    if(base[piece.id]===piece.hash)continue;
    const doc={body:piece.body};
    if(crmSyncLogic.cloudPayloadTooLarge(doc))throw Object.assign(new Error('One CRM record is too large to save in the cloud.'),{code:'invalid-argument',tooBig:true});
    transaction.set(chunkDoc(piece.id),doc);writes++;
   }
   const next={...base,...nextHashes};
   for(const id of Object.keys(base))if(!nextHashes[id]&&base[id]===freshHashes[id])delete next[id];
   for(const id of absent)if(!nextHashes[id])delete next[id];
   if(crmSyncLogic.canonicalSerialize(next)!==crmSyncLogic.canonicalSerialize(base)){lastPushedHash=crmSyncLogic.canonicalSerialize(next);transaction.set(cloudDocument,{format:3,chunks:next,content:contentHash});writes++}
   committed={writes,next,pieces:nextPieces,removed:Object.keys(base).filter(id=>!next[id])};
  });
  if(committed?.writes)noteUse('writes',committed.writes,'crm save');
  for(const id of committed?.removed||[])await chunkDoc(id).delete().catch(()=>{});
  if(committed?.removed?.length)noteUse('deletes',committed.removed.length);
  if(committed){rememberPieces(committed.pieces,committed.next);wroteCloud=committed.writes>0;console.info(`[crm-sync] saved ${committed.pieces.length} cloud parts. ${usageSentence()}`)}
 }
 const serverMerged=reconciled;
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
 if(foldedV2)localStorage.setItem(V2_IMPORT_KEY,new Date().toISOString());
 if(outcome.followUp){cloudSyncQueued=true;showSyncState('Syncing…','busy')}
 else{localStorage.removeItem(CLOUD_DIRTY_KEY);pauseAttempts={quota:0,rejected:0,transient:0,loop:0};showSyncState(navigator.onLine?'✓ Synced':'Offline — saved','synced');console.info(`[crm-sync] ${usageSentence()}`)}
 if(!syncBlocked()&&(wroteCloud||publicPublishPending||!localStorage.getItem(PUBLIC_PUBLISH_KEY)))await publishPublicListings(outcome.merged);
 await refreshCloudUi();
 return true;
}
async function syncFromServer(source){
 if(!cloudDocument)return false;
 if(!navigator.onLine){showSyncState('Offline — saved','synced');return false}
 if(source==='manual'){
  const wait=syncBlockKind==='quota'?60000:15000;
  if(Date.now()-lastManualAttemptAt<wait){if(syncBlocked())showPausedState();return false}
  lastManualAttemptAt=Date.now();
  syncBlockedUntil=0;syncBlockKind='';clearTimeout(syncRetryTimer);automaticAttempts=[];chainedSyncs=0;
 }else if(syncBlocked()){showPausedState();return false}
 else if((source==='chain'||source==='snapshot')&&chainedSyncs>5){enterPause({kind:'loop',retryMs:5*60*1000,label:'Sync paused — saved here',stopListeners:true});return false}
 else if(source!=='chain'&&source!=='snapshot')chainedSyncs=0;
 if(source!=='manual'&&tripAutomaticBudget())return false;
 if(cloudSyncRunning){cloudSyncQueued=true;return false}
 const epoch=++syncEpoch;
 cloudSyncRunning=true;showSyncState('Checking cloud…','busy');
 const timer=setTimeout(()=>{if(!syncStillCurrent(epoch))return;syncEpoch++;cloudSyncRunning=false;cloudSyncQueued=false;pauseForCloudError(Object.assign(new Error('Sync is taking too long. Your changes are saved on this device.'),{code:'deadline-exceeded'}))},45000);
 try{
  const synced=await runSyncBody(epoch);
  if(!syncStillCurrent(epoch))return false;
  clearTimeout(timer);
  return synced;
 }catch(error){
  if(!syncStillCurrent(epoch))return false;
  clearTimeout(timer);
  console.error(error);
  cloudSyncQueued=false;
  pauseForCloudError(error);
  return false;
 }finally{
  // A listener-driven sync must keep the chain count. Resetting it here let a
  // snapshot that still looked dirty start a fresh loop after every write.
  if(syncStillCurrent(epoch)){clearTimeout(timer);cloudSyncRunning=false;if(syncBlocked())cloudSyncQueued=false;else if(cloudSyncQueued){chainedSyncs++;if(chainedSyncs>5){cloudSyncQueued=false;enterPause({kind:'loop',retryMs:5*60*1000,label:'Sync paused — saved here',stopListeners:true})}else queueAnotherSync()}else chainedSyncs=0}
 }
}
async function importOpenHouseSubmissions(snapshot){if(syncBlocked()||openHouseImportRunning||!snapshot||snapshot.empty)return;openHouseImportRunning=true;try{for(const document of snapshot.docs){const lead=document.data(),current=await read(),email=String(lead.email||'').trim().toLowerCase(),phone=String(lead.phone||'').replace(/\D/g,''),existing=(current.tables.contacts||[]).find(c=>(email&&String(c.email||'').trim().toLowerCase()===email)||(phone&&String(c.phone||'').replace(/\D/g,'')===phone));const roles=String(lead.role||'Buyer').split(',').filter(x=>['Buyer','Seller'].includes(x));let contact;if(existing){contact=await localApi(`/contacts/${existing.id}`,{method:'PUT',body:JSON.stringify({...existing,roles:[...new Set([...(existing.roles||[]),...roles])],budget_min:Number(lead.budget_min||existing.budget_min||0),budget_max:Number(lead.budget_max||existing.budget_max||0),bedrooms:Number(lead.bedrooms||existing.bedrooms||0),pool:lead.pool||existing.pool||'',area:lead.area||existing.area||'',subdivision:lead.subdivision||existing.subdivision||'',important_feature:lead.important_feature||existing.important_feature||''})});const after=await read();for(const role of roles){const type=role.toLowerCase();if(!(after.tables.opportunities||[]).some(x=>x.contact_id===contact.id&&x.type===type&&x.status!=='closed'))await localApi('/opportunities',{method:'POST',body:JSON.stringify({contact_id:contact.id,type,stage:'New Lead',title:`${role} opportunity`,value:0,details:{},status:'active'})})}}else{contact=await localApi('/contacts',{method:'POST',body:JSON.stringify({first_name:lead.first_name,last_name:lead.last_name,phone:lead.phone,email:lead.email,preferred_contact:'Text',source:'Open House',roles,budget_min:Number(lead.budget_min||0),budget_max:Number(lead.budget_max||0),bedrooms:Number(lead.bedrooms||0),pool:lead.pool||'',area:lead.area||'',subdivision:lead.subdivision||'',important_feature:lead.important_feature||'',tags:['Open House Sign-in'],notes:[lead.timeframe&&`Timeframe: ${lead.timeframe}`,lead.agent_status&&`Working with agent: ${lead.agent_status}`,lead.preapproved&&`Financing: ${lead.preapproved}`,lead.listing_address&&`Visited: ${lead.listing_address}`].filter(Boolean).join('\n'),apply_plan:true})})}
if(lead.listing_id)contact=await localApi(`/contacts/${contact.id}`,{method:'PUT',body:JSON.stringify({...contact,source:'Open House',open_house_listing_id:Number(lead.listing_id)})});
await localApi('/activities',{method:'POST',body:JSON.stringify({contact_id:contact.id,type:'Note',direction:'Incoming',subject:`Open-house sign-in — ${lead.listing_address||'Property'}`,body:`Submitted from the open-house sign-in form. Timeframe: ${lead.timeframe||'Not provided'}.`,occurred_at:localDateKey(),listing_id:Number(lead.listing_id)||null,open_house_submission_id:document.id})});
const latest=await read();
const listingLink=publicListingInfoUrl(lead.listing_id,lead.listing_address),thankYouText=`Hi, this is Eric Hepple with Paradise Property Brokers Inc, thank you for stopping by my open house at ${lead.listing_address||'the property'}! What did you think of the property?\n\nHere are the property details, photos, slideshow, and flyer when available: ${listingLink}`;
const existingThankYou=(latest.tables.communication_drafts||[]).find(x=>x.contact_id===contact.id&&x.status==='draft'&&x.subject==='Open house thank you'&&(x.source_id===document.id||x.body===thankYouText));if(existingThankYou)await localApi(`/communication_drafts/${existingThankYou.id}`,{method:'PUT',body:JSON.stringify({...existingThankYou,body:thankYouText,source:'Open house sign-in',source_id:document.id})});else if(!(latest.tables.communication_drafts||[]).some(x=>x.source_id===document.id))await localApi('/communication_drafts',{method:'POST',body:JSON.stringify({contact_id:contact.id,channel:'Text',subject:'Open house thank you',body:thankYouText,status:'draft',source:'Open house sign-in',source_id:document.id})});
if(!(latest.tables.notifications||[]).some(x=>x.source_id===document.id))await localApi('/notifications',{method:'POST',body:JSON.stringify({type:'open_house_sign_in',source_id:document.id,contact_id:contact.id,title:`${lead.first_name} ${lead.last_name} signed in`,message:lead.listing_address||'Open house',action_label:'Text Thank You',action_phone:lead.phone||contact.phone||'',action_body:thankYouText,read:false})});
clearTimeout(cloudWriteTimer);while(cloudSyncRunning)await new Promise(resolve=>setTimeout(resolve,100));const synced=await syncFromServer();if(!synced){if(!syncBlocked())showSyncState('Lead import error','error');return}
await document.ref.update({imported:true,imported_at:firebase.firestore.FieldValue.serverTimestamp(),imported_by:cloudUser.uid,contact_id:contact.id});noteUse('writes',1,'open house import');if(typeof refreshNotifications==='function')await refreshNotifications();if(typeof toast==='function')toast(`New open-house lead: ${lead.first_name} ${lead.last_name}`)}}catch(error){console.error(error);const policy=crmSyncLogic.cloudErrorPolicy(error,1);if(policy.kind==='quota'||policy.kind==='rejected')pauseForCloudError(error);else if(!syncBlocked())showSyncState('Lead import error','error')}finally{openHouseImportRunning=false}}
function watchOpenHouseSubmissions(){openHouseUnsubscribe?.();openHouseUnsubscribe=firebase.firestore().collection('open_house_submissions').where('imported','==',false).onSnapshot(snapshot=>{noteQuery(snapshot);importOpenHouseSubmissions(snapshot)},onRemoteError)}
function wireSyncButton(){const button=syncButton();if(!button||!cloudUser)return;button.disabled=false;button.onclick=()=>syncFromServer('manual');if(!button.title)button.title='Check for updates from your other devices'}
function requestCloudRefresh(){if(!cloudUser||!navigator.onLine||syncBlocked())return;if(!cloudUnsubscribe){resumeListeners();syncFromServer('refresh');return}if(localStorage.getItem(CLOUD_DIRTY_KEY))syncFromServer('refresh')}
async function connectCloud(user){if(user.email?.toLowerCase()!==CRM_OWNER_EMAIL){await firebase.auth().signOut();alert('This CRM is restricted to the owner’s Google account.');return}const sameSession=cloudUser?.uid===user.uid&&cloudUnsubscribe;cloudUser=user;v2Document=firebase.firestore().doc(`users/${user.uid}/crm/main-v2`);legacyDocument=firebase.firestore().doc(`users/${user.uid}/crm/main`);cloudDocument=firebase.firestore().doc(`users/${user.uid}/crm/manifest-v3`);wireSyncButton();if(syncBlocked()){showPausedState();return}if(sameSession)return;showSyncState('Connecting…','busy');try{resumeListeners()}finally{wireSyncButton()}const current=await read();createDailyBackup(current).catch(error=>{console.error(error);const policy=crmSyncLogic.cloudErrorPolicy(error,1);if(policy.kind==='quota')pauseForCloudError(error)});syncPendingDocumentFiles();syncFromServer('connect')}
// Offline records stay in IndexedDB. Firestore multi-tab persistence was crashing the client after a rejected write.
async function initializeCloudSync(){if(!window.firebase){installSignInButton();showSyncState('Sync unavailable','error');return}try{firebase.initializeApp(firebaseConfig);await firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL);window.dispatchEvent(new CustomEvent('crm:firebase-ready'));console.info(`[crm-sync] ${usageSentence()}`);firebase.auth().onAuthStateChanged(user=>user?connectCloud(user):installSignInButton())}catch(error){console.error(error);installSignInButton();showSyncState('Try sign in again','error')}}
document.addEventListener('crm:local-write',()=>{if(applyingCloud)return;localStorage.setItem(CLOUD_DIRTY_KEY,new Date().toISOString());if(!cloudDocument)return;clearTimeout(cloudWriteTimer);if(!navigator.onLine){showSyncState('Offline — saved','synced');return}if(syncBlocked()){showPausedState();return}showSyncState('Syncing…','busy');cloudWriteTimer=setTimeout(async()=>{try{if(syncBlocked()){showPausedState();return}if(!navigator.onLine){showSyncState('Offline — saved','synced');return}await syncPendingDocumentFiles();await syncFromServer('edit');if(!syncBlocked())await createDailyBackup(await read())}catch(error){console.error(error);pauseForCloudError(error)}},500)});
document.addEventListener('crm:document-delete',event=>deleteCloudFile(event.detail).catch(error=>{console.error(error);const policy=crmSyncLogic.cloudErrorPolicy(error,1);if(policy.kind==='quota'||policy.kind==='rejected')pauseForCloudError(error)}));
window.addEventListener('online',()=>{if(!cloudUser||syncBlocked())return;showSyncState('Reconnecting…','busy');resumeListeners();syncFromServer('online')});
window.addEventListener('offline',()=>{if(cloudUser)showSyncState('Offline — saved','synced')});
window.addEventListener('pageshow',()=>requestCloudRefresh());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')requestCloudRefresh()});
cloudRefreshTimer=setInterval(requestCloudRefresh,600000);
window.addEventListener('DOMContentLoaded',initializeCloudSync);
