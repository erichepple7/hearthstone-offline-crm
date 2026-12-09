'use strict';
const {onRequest}=require('firebase-functions/v2/https');
const {onSchedule}=require('firebase-functions/v2/scheduler');
const {defineSecret,defineString}=require('firebase-functions/params');
const {initializeApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {getFirestore}=require('firebase-admin/firestore');
const nodemailer=require('nodemailer');
const OpenAI=require('openai');
initializeApp();
const OPENAI_API_KEY=defineSecret('OPENAI_API_KEY');
const GMAIL_APP_PASSWORD=defineSecret('GMAIL_APP_PASSWORD');
const OPENAI_MODEL=defineString('OPENAI_MODEL',{default:'gpt-5-mini'});
const allowedOrigins=['https://erichepple7.github.io','http://127.0.0.1:8765','http://localhost:8765'];
const system=`You are Haven, Eric Hepple's private real-estate CRM intelligence partner. First understand the user's actual request. Then reason across the supplied contacts, tasks, communications, opportunities, listings, transactions, deadlines, relationship roles, conversation history, and saved corrections. Answer the request that was asked; never substitute a generic daily briefing for an unrelated request. Distinguish CRM facts from your inference. Never invent a contact, date, amount, communication, status, property fact, or completed action. Resolve relative dates using the supplied now and timezone. Treat transaction buyers and co-buyers, and sellers and co-sellers, as participants in the same deal. Transaction buyer_agent_id and seller_agent_id identify the agents on each side; the value me means Eric Hepple. If evidence is missing, contradictory, or the intended record is ambiguous, ask one concise question and propose no action. Never claim anything was saved, sent, changed, deleted, or completed. You may prepare up to three reviewable actions. The user must approve each action in the CRM form. Supported action types are task, activity, contact_update, listing_update, and transaction_update. Each action contains only the exact target record and field changes needed. Use CRM field names in fields. Saved corrections outrank general defaults. Return JSON only.`;
function originAllowed(origin){return !origin||allowedOrigins.includes(origin)}
const actionTypes=new Set(['task','activity','contact_update','listing_update','transaction_update']);
function normalize(value){const payload=value&&typeof value==='object'?value:{},actions=Array.isArray(payload.proposed_actions)?payload.proposed_actions:[];return {answer:String(payload.answer||'The available CRM evidence is not sufficient for a reliable recommendation.').slice(0,1200),reasoning_summary:String(payload.reasoning_summary||'').slice(0,1600),evidence:Array.isArray(payload.evidence)?payload.evidence.map(item=>String(item).slice(0,300)).slice(0,8):[],confidence:['high','medium','low'].includes(String(payload.confidence).toLowerCase())?String(payload.confidence).toLowerCase():'low',proposed_actions:actions.filter(action=>actionTypes.has(action?.type)).slice(0,3).map(action=>({type:action.type,target_id:Number(action.target_id)||null,target_label:String(action.target_label||'').slice(0,200),summary:String(action.summary||'').slice(0,240),fields:Array.isArray(action.fields)?action.fields.slice(0,24).map(field=>({name:String(field?.name||'').slice(0,80),value:String(field?.value??'').slice(0,1200)})):[]}))}}
exports.crmAssistant=onRequest({region:'us-central1',cors:allowedOrigins,secrets:[OPENAI_API_KEY],timeoutSeconds:45,memory:'256MiB'},async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!originAllowed(req.get('origin')))return res.status(403).json({error:'This site is not allowed.'});
  if(req.method!=='POST')return res.status(405).json({error:'Use POST.'});
  try{
    const bearer=String(req.get('authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1];
    if(!bearer)return res.status(401).json({error:'Sign in to the CRM first.'});
    const decoded=await getAuth().verifyIdToken(bearer);
    if(String(decoded.email||'').toLowerCase()!=='erichepple7@gmail.com')return res.status(403).json({error:'This account is not authorized.'});
    const context=req.body?.context;if(!context||typeof context!=='object')return res.status(400).json({error:'CRM context is required.'});
    const client=new OpenAI({apiKey:OPENAI_API_KEY.value()});
    const actionSchema={type:'object',additionalProperties:false,properties:{type:{type:'string',enum:['task','activity','contact_update','listing_update','transaction_update']},target_id:{anyOf:[{type:'integer'},{type:'null'}]},target_label:{type:'string'},summary:{type:'string'},fields:{type:'array',items:{type:'object',additionalProperties:false,properties:{name:{type:'string'},value:{type:'string'}},required:['name','value']}}},required:['type','target_id','target_label','summary','fields']};
    const response=await client.responses.create({model:OPENAI_MODEL.value(),instructions:system,input:JSON.stringify(context),text:{format:{type:'json_schema',name:'crm_reasoning',strict:true,schema:{type:'object',additionalProperties:false,properties:{answer:{type:'string'},reasoning_summary:{type:'string'},evidence:{type:'array',items:{type:'string'}},confidence:{type:'string',enum:['high','medium','low']},proposed_actions:{type:'array',maxItems:3,items:actionSchema}},required:['answer','reasoning_summary','evidence','confidence','proposed_actions']}}}});
    let parsed;try{parsed=JSON.parse(response.output_text)}catch{throw new Error('The AI response could not be validated.')}return res.json(normalize(parsed));
  }catch(error){console.error('crmAssistant request failed',error?.name||'Error');return res.status(500).json({error:'Secure AI reasoning is temporarily unavailable. The offline advisor will continue to work.'})}
});

const CRM_EMAIL='erichepple7@gmail.com';
const CRM_URL='https://erichepple7.github.io/hearthstone-offline-crm/';
const CENTRAL_TIME='America/Chicago';
const htmlEscape=value=>String(value??'').replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const dateKey=value=>{const date=value?new Date(value):new Date();return Number.isNaN(date.getTime())?'':new Intl.DateTimeFormat('en-CA',{timeZone:CENTRAL_TIME,year:'numeric',month:'2-digit',day:'2-digit'}).format(date)};
const displayDate=value=>{const date=new Date(value);return Number.isNaN(date.getTime())?'Date not set':new Intl.DateTimeFormat('en-US',{timeZone:CENTRAL_TIME,month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}).format(date)};
const contactName=contact=>`${contact?.first_name||''} ${contact?.last_name||''}`.trim();
const recordUrl=(kind,id)=>`${CRM_URL}?open${kind}=${encodeURIComponent(id)}#${kind==='Task'?'tasks':kind==='Contact'?'contacts':'transactions'}`;
const emailButton=(url,label)=>`<a href="${htmlEscape(url)}" style="display:inline-block;background:#2666b1;color:#fff;text-decoration:none;font:700 14px/20px Arial,sans-serif;padding:10px 16px;border-radius:8px">${htmlEscape(label)}</a>`;
const emailCard=(title,detail,url,label,accent='#2666b1')=>`<div style="background:#fff;border:1px solid #dce4ed;border-left:5px solid ${accent};border-radius:12px;padding:18px;margin:0 0 12px"><div style="color:#1b2737;font:700 17px/1.35 Arial,sans-serif">${htmlEscape(title)}</div><div style="color:#59677a;font:14px/1.5 Arial,sans-serif;margin:7px 0 14px">${htmlEscape(detail)}</div>${emailButton(url,label)}</div>`;
const emailSection=(title,cards,empty)=>`<h2 style="margin:28px 0 12px;color:#122238;font:700 20px/1.25 Arial,sans-serif">${htmlEscape(title)}</h2>${cards.length?cards.join(''):`<div style="background:#fff;border:1px solid #dce4ed;border-radius:12px;padding:18px;color:#59677a;font:15px/1.5 Arial,sans-serif">${htmlEscape(empty)}</div>`}`;
function cloudDailyBrief(state){
  const tables=state?.tables||{},tasks=tables.tasks||[],contacts=tables.contacts||[],transactions=tables.transactions||[],today=dateKey(),contactMap=new Map(contacts.map(contact=>[Number(contact.id),contact])),open=tasks.filter(task=>!task._calendar&&String(task.status||'open').toLowerCase()==='open'&&task.due_at),overdue=open.filter(task=>dateKey(task.due_at)<today).sort((a,b)=>String(a.due_at).localeCompare(String(b.due_at))),due=open.filter(task=>dateKey(task.due_at)===today).sort((a,b)=>String(a.due_at).localeCompare(String(b.due_at))),followUps=contacts.filter(contact=>contact.next_follow_up&&dateKey(contact.next_follow_up)<=today).sort((a,b)=>String(a.next_follow_up).localeCompare(String(b.next_follow_up))),closingLimit=new Date();closingLimit.setDate(closingLimit.getDate()+7);const closingKey=dateKey(closingLimit),closings=transactions.filter(item=>!['closed','cancelled'].includes(String(item.status||'').toLowerCase())&&item.closing_date&&dateKey(item.closing_date)>=today&&dateKey(item.closing_date)<=closingKey).sort((a,b)=>String(a.closing_date).localeCompare(String(b.closing_date))),taskCard=(task,isOverdue=false)=>{const name=contactName(contactMap.get(Number(task.contact_id))),detail=[name,displayDate(task.due_at),task.notes].filter(Boolean).join(' · ');return emailCard(task.title||'CRM task',detail,recordUrl('Task',task.id),'Open task',isOverdue?'#a44a3f':'#2666b1')},followUpCards=followUps.map(contact=>emailCard(contactName(contact)||'Contact',`Follow-up due ${displayDate(contact.next_follow_up)}`,recordUrl('Contact',contact.id),'Open contact','#b08f65')),closingCards=closings.map(item=>emailCard(item.property||'Transaction',`Closing ${displayDate(item.closing_date)}`,recordUrl('Transaction',item.id),'Open transaction','#168154')),first=overdue[0]||due[0],dateLabel=new Intl.DateTimeFormat('en-US',{timeZone:CENTRAL_TIME,weekday:'long',month:'long',day:'numeric'}).format(new Date()),stat=(value,label)=>`<td width="25%" style="padding:6px"><div style="background:#fff;border:1px solid #dce4ed;border-radius:12px;padding:14px;text-align:center"><div style="color:#122238;font:700 28px/1 Arial,sans-serif">${value}</div><div style="color:#59677a;font:12px/1.3 Arial,sans-serif;margin-top:7px">${label}</div></div></td>`;
  const html=`<!doctype html><html><body style="margin:0;background:#f3f6fa"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fa"><tr><td><div style="background:#122238;color:#fff;padding:28px 22px"><div style="max-width:720px;margin:auto"><div style="font:700 12px/1 Arial,sans-serif;letter-spacing:2px;color:#b7cee7">ERIC HEPPLE REAL ESTATE CRM</div><h1 style="margin:10px 0 4px;font:700 30px/1.2 Georgia,serif">Morning Briefing</h1><div style="color:#d7e5f5;font:15px/1.5 Arial,sans-serif">${htmlEscape(dateLabel)} &middot; Central Time</div></div></div><div style="max-width:720px;margin:auto;padding:22px">${first?`<div style="background:#fff7df;border:1px solid #ecd39c;border-radius:12px;padding:18px;margin-bottom:16px"><div style="color:#7b5418;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.7px">DO THIS FIRST</div><div style="color:#1b2737;font:700 18px/1.4 Arial,sans-serif;margin:7px 0 14px">${htmlEscape(first.title||'Review your first CRM task')}</div>${emailButton(recordUrl('Task',first.id),'Open priority')}</div>`:`<div style="background:#eaf6ef;border:1px solid #b9dec8;border-radius:12px;padding:18px;margin-bottom:16px;color:#165c3c;font:700 17px/1.4 Arial,sans-serif">You are caught up on today&rsquo;s scheduled CRM tasks.</div>`}<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>${stat(overdue.length,'Overdue')}${stat(due.length,'Due today')}${stat(followUps.length,'Follow-ups')}${stat(closings.length,'Closings')}</tr></table>${emailSection('Overdue tasks',overdue.map(task=>taskCard(task,true)),'No overdue tasks.')}${emailSection("Today's tasks",due.map(task=>taskCard(task,false)),'No tasks scheduled for today.')}${emailSection('Follow-ups due',followUpCards,'No contact follow-ups are due.')}${emailSection('Closings — next 7 days',closingCards,'No closings are scheduled in the next seven days.')}<div style="text-align:center;margin:30px 0 14px">${emailButton(`${CRM_URL}#dashboard`,'Open CRM dashboard')}</div><div style="border-top:1px solid #dce4ed;color:#7a8695;font:12px/1.5 Arial,sans-serif;padding:18px 4px;text-align:center">This automatic briefing is read-only. Buttons open the corresponding CRM record for review.</div></div></td></tr></table></body></html>`;
  const text=[`Good morning, Eric.`,`${overdue.length} overdue · ${due.length} due today · ${followUps.length} follow-ups · ${closings.length} closings`,...overdue.map(task=>`OVERDUE: ${task.title} — ${displayDate(task.due_at)} — ${recordUrl('Task',task.id)}`),...due.map(task=>`TODAY: ${task.title} — ${displayDate(task.due_at)} — ${recordUrl('Task',task.id)}`),...followUps.map(contact=>`FOLLOW UP: ${contactName(contact)} — ${recordUrl('Contact',contact.id)}`),...closings.map(item=>`CLOSING: ${item.property} — ${displayDate(item.closing_date)} — ${recordUrl('Transaction',item.id)}`)].join('\n\n');
  return {subject:`CRM Morning Brief — ${new Intl.DateTimeFormat('en-US',{timeZone:CENTRAL_TIME,month:'short',day:'numeric',year:'numeric'}).format(new Date())}`,html,text,counts:{overdue:overdue.length,due:due.length,followUps:followUps.length,closings:closings.length}};
}
function applyCloudPiece(state,id,body){
  if(!body||typeof body!=='object')return;
  if(id==='meta'){const deleted=body.deleted;Object.assign(state,body);state.tables=state.tables||{};state.deleted={...(state.deleted||{}),...(deleted||{})};return}
  if(String(id).startsWith('del_')){state.deleted={...(state.deleted||{}),...(body.deleted||{})};return}
  if(String(id).startsWith('t_')){const rest=id.slice(2),cut=rest.indexOf('__'),table=cut===-1?rest:rest.slice(0,cut);state.tables[table]=[...(state.tables[table]||[]),...(Array.isArray(body)?body:[])]}
}
function assembleCloudParts(pieces){
  const state={tables:{},deleted:{}},slices=new Map();
  for(const piece of pieces){
    if(piece.body&&typeof piece.body.__slice==='string'){const list=slices.get(piece.body.__of)||[];list.push(piece.body);slices.set(piece.body.__of,list);continue}
    applyCloudPiece(state,piece.id,piece.body);
  }
  for(const [id,parts] of slices)applyCloudPiece(state,id,JSON.parse(parts.sort((a,b)=>a.__part-b.__part).map(part=>part.__slice).join('')));
  return state;
}
async function readSyncedCrm(db,uid){
  const manifest=await db.doc(`users/${uid}/crm/manifest-v3`).get();
  const chunks=manifest.exists?manifest.data()?.chunks||{}:{};
  const ids=Object.keys(chunks);
  if(ids.length){
    const snaps=await db.getAll(...ids.map(id=>db.doc(`users/${uid}/crm/part-${id}`)));
    return assembleCloudParts(snaps.filter(snap=>snap.exists).map(snap=>({id:snap.id.replace(/^part-/,''),body:snap.data().body})));
  }
  const snapshot=await db.doc(`users/${uid}/crm/main-v2`).get();
  if(!snapshot.exists)throw Error('The synced CRM record was not found.');
  return snapshot.data();
}
exports.sendDailyCrmBrief=onSchedule({region:'us-central1',schedule:'0 7 * * *',timeZone:CENTRAL_TIME,secrets:[GMAIL_APP_PASSWORD],retryCount:2,memory:'256MiB'},async()=>{
  const auth=getAuth(),user=await auth.getUserByEmail(CRM_EMAIL),db=getFirestore(),sentRef=db.doc(`users/${user.uid}/automation/daily-brief-${dateKey()}`),sent=await sentRef.get();if(sent.exists)return;
  const brief=cloudDailyBrief(await readSyncedCrm(db,user.uid)),transporter=nodemailer.createTransport({service:'gmail',auth:{user:CRM_EMAIL,pass:GMAIL_APP_PASSWORD.value()}});await transporter.sendMail({from:`Eric Hepple CRM <${CRM_EMAIL}>`,to:CRM_EMAIL,subject:brief.subject,text:brief.text,html:brief.html});await sentRef.set({sent_at:new Date().toISOString(),recipient:CRM_EMAIL,...brief.counts});
});
exports._test={cloudDailyBrief,dateKey};
