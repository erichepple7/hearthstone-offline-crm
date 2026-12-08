/* Website intake is append-only for visitors; only the CRM owner can import it. */
function websiteLeadId(key) {
 let n=0; for(const c of String(key)) n=(n*31+c.charCodeAt(0))%1099511627776;
 return -(n+1);
}
function mergeWebsiteInquiry(state,lead,key,now=new Date().toISOString()) {
 const tables=state.tables??={};
 for(const name of ['contacts','opportunities','activities','tasks','notifications']) tables[name]??=[];
 const sourceId='website:'+key;
 const prior=tables.activities.find(x=>x.website_submission_id===key);
 if(prior)return {state,contactId:prior.contact_id};
 const email=String(lead.email||'').trim().toLowerCase(),phone=String(lead.phone||'').replace(/\D/g,'');
 const roles=lead.intent==='Both'?['Buyer','Seller']:[lead.intent==='Selling'?'Seller':'Buyer'];
 const touch=x=>({...x,updated_at:now,_modified_at:now});
 const create=(kind,x)=>touch({id:websiteLeadId(sourceId+':'+kind),created_at:now,...x});
 let contact=tables.contacts.find(x=>(email&&String(x.email||'').trim().toLowerCase()===email)||(phone&&String(x.phone||'').replace(/\D/g,'')===phone));
 const note=['Website inquiry: '+lead.intent,'Preferred area: '+lead.area,lead.address&&'Property address: '+lead.address,lead.message&&'Plans: '+lead.message].filter(Boolean).join('\n');
 if(contact){
  Object.assign(contact,touch({...contact,roles:[...new Set([...(contact.roles||[]),...roles])],tags:[...new Set([...(contact.tags||[]),'Website Lead'])]}));
 } else {
  contact=create('contact',{first_name:lead.first_name,last_name:lead.last_name,email,phone:lead.phone,source:'Website',roles,tags:['Website Lead'],area:lead.area,notes:note,preferred_contact:'Email'});
  tables.contacts.push(contact);
 }
 for(const role of roles){const type=role.toLowerCase();if(!tables.opportunities.some(x=>Number(x.contact_id)===Number(contact.id)&&x.type===type&&!['closed','lost','cancelled'].includes(String(x.status||'').toLowerCase())))tables.opportunities.push(create(type,{contact_id:contact.id,type,stage:'New Lead',title:role+' opportunity',value:0,details:{source:'Website',property_address:lead.address||''},status:'active'}));}
 tables.activities.push(create('activity',{contact_id:contact.id,type:'Note',direction:'Incoming',subject:'Website inquiry — '+lead.intent,body:note,occurred_at:now,website_submission_id:key}));
 tables.tasks.push(create('task',{contact_id:contact.id,title:'Follow up on website inquiry',notes:note,priority:'High',status:'open',due_at:now,reminder_minutes:0,automation_key:sourceId}));
 tables.notifications.push(create('notification',{contact_id:contact.id,type:'website_inquiry',source_id:sourceId,title:'New Website Inquiry',message:[lead.first_name,lead.last_name,'—',lead.intent,lead.area].join(' '),read:false}));
 return {state,contactId:contact.id};
}
let websiteUnsubscribe=null,websiteImportRunning=false,websiteImportAgain=false;
function noteWebsiteRead(count){window.crmNoteFirestoreUse?.('reads',count)}
function noteWebsiteWrite(count){window.crmNoteFirestoreUse?.('writes',count)}
async function importWebsiteSubmissions(snapshot){
 if(window.crmSyncBlocked?.())return;
 if(websiteImportRunning){websiteImportAgain=true;return;}
 if(snapshot.empty||!cloudUser||!cloudDocument)return;
 websiteImportRunning=true;
 try{
  for(const document of snapshot.docs){
   const local=await read();
   const result=await firebase.firestore().runTransaction(async transaction=>{
    const fresh=await transaction.get(document.ref);
    noteWebsiteRead(1);
    if(!fresh.exists||fresh.data().imported)return null;
    const remote=await transaction.get(cloudDocument);
    noteWebsiteRead(1);
    const state=merge(copy(local),remote.exists?remote.data():{tables:{},deleted:{}});
    const result=mergeWebsiteInquiry(state,fresh.data(),document.id);
    transaction.set(cloudDocument,cloudSafe(result.state));
    noteWebsiteWrite(1);
    transaction.update(document.ref,{imported:true,imported_at:firebase.firestore.FieldValue.serverTimestamp(),imported_by:cloudUser.uid,contact_id:result.contactId});
    noteWebsiteWrite(1);
    return result;
   });
   if(result){applyingCloud=true;try{await write(merge(await read(),result.state))}finally{applyingCloud=false}await refreshCloudUi();if(typeof refreshNotifications==='function')await refreshNotifications();if(typeof toast==='function')toast('New website inquiry received');}
  }
 }catch(error){console.error('Website intake:',error);if(window.crmPauseForCloudError)window.crmPauseForCloudError(error);else if(typeof showSyncState==='function')showSyncState('Website lead import pending','error');}
 finally{websiteImportRunning=false;if(websiteImportAgain&&!window.crmSyncBlocked?.()){websiteImportAgain=false;firebase.firestore().collection('website_submissions').where('imported','==',false).get().then(snapshot=>{noteWebsiteRead(Math.max(1,snapshot.size||1));return importWebsiteSubmissions(snapshot)}).catch(error=>{console.error(error);window.crmPauseForCloudError?.(error)})}else websiteImportAgain=false}
}
function stopWebsiteSubmissions(){websiteUnsubscribe?.();websiteUnsubscribe=null}
function watchWebsiteSubmissions(){if(websiteUnsubscribe)return;websiteUnsubscribe=firebase.firestore().collection('website_submissions').where('imported','==',false).onSnapshot(snapshot=>{if(!snapshot.metadata?.fromCache){const changes=snapshot.docChanges?.()||[];noteWebsiteRead(changes.length||Math.max(snapshot.size||0,1))}importWebsiteSubmissions(snapshot)},error=>{console.error('Website intake:',error);window.crmPauseForCloudError?.(error)})}
window.crmWebsiteIntake={watch:watchWebsiteSubmissions,stop:stopWebsiteSubmissions};
if(typeof module!=='undefined')module.exports={mergeWebsiteInquiry,websiteLeadId};
