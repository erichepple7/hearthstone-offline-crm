const assert=require('assert');
const fs=require('fs');
const vm=require('vm');

function test(name,fn){return Promise.resolve().then(fn).then(()=>console.log('ok',name),error=>{console.error('FAIL',name);throw error})}

function extractFunction(source,name){
 const token=`function ${name}(`;
 let start=source.indexOf(token);
 if(start<0) throw new Error('missing '+name);
 if(source.slice(Math.max(0,start-6),start)==='async ') start-=6;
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

function oldB64(bytes){return btoa(String.fromCharCode(...bytes))}
function randomBytes(size){const out=new Uint8Array(size);for(let index=0;index<size;index+=65536)crypto.getRandomValues(out.subarray(index,Math.min(size,index+65536)));return out}
function sameBytes(left,right){
 if(left.length!==right.length) return false;
 for(let index=0;index<left.length;index++) if(left[index]!==right[index]) return false;
 return true;
}

const source=fs.readFileSync('./offline-store.js','utf8');
const context={crypto,btoa,atob,TextEncoder,Uint8Array};
vm.createContext(context);
for(const name of ['keyFrom','b64','unb64']) vm.runInContext(extractFunction(source,name),context,{filename:name+'.js'});

(async()=>{
 await test('chunked base64 matches the old encoder on small inputs',async()=>{
  for(const size of [0,1,2,255,256,1024,4096,8000,0x7fff]){
   const bytes=randomBytes(size);
   const encoded=context.b64(bytes);
   assert.strictEqual(encoded,oldB64(bytes),`size ${size}`);
   assert.ok(sameBytes(context.unb64(encoded),bytes),`round trip ${size}`);
  }
  const boundary=randomBytes(0x8000+5);
  assert.ok(sameBytes(context.unb64(context.b64(boundary)),boundary));
 });

 await test('a backup of at least 20 MB round-trips with PBKDF2-SHA256 and AES-GCM',async()=>{
  assert.match(extractFunction(source,'keyFrom'),/iterations:250000,hash:'SHA-256'/);
  assert.match(extractFunction(source,'keyFrom'),/name:'AES-GCM',length:256/);
  assert.match(extractFunction(source,'exportOfflineBackup'),/catch\(error\)\{console\.error\(error\);alert\(`Backup export failed: \$\{error\?\.message\|\|error\}`\)\}/);
  assert.match(extractFunction(source,'importOfflineBackup'),/alert\(`The backup could not be imported\. \$\{error\?\.message\|\|error\}`\)/);
  assert.match(source,/alert\(`The pasted backup could not be imported\. \$\{error\?\.message\|\|error\}`\)/);
  const plain=randomBytes(20*1024*1024+64);
  const salt=randomBytes(16);
  const iv=randomBytes(12);
  const passphrase='crm-backup-test';
  const encryptKey=await context.keyFrom(passphrase,salt,['encrypt']);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},encryptKey,plain));
  const payload={format:'hearthstone-encrypted-backup',version:1,salt:context.b64(salt),iv:context.b64(iv),data:context.b64(cipher)};
  const text=JSON.stringify(payload);
  const parsed=JSON.parse(text);
  assert.strictEqual(parsed.format,'hearthstone-encrypted-backup');
  assert.ok(parsed.data.length>plain.length);
  const decryptKey=await context.keyFrom(passphrase,context.unb64(parsed.salt),['decrypt']);
  const restored=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:context.unb64(parsed.iv)},decryptKey,context.unb64(parsed.data)));
  assert.ok(plain.length>=20*1024*1024);
  assert.ok(sameBytes(restored,plain));
 });

 console.log('all backup crypto tests passed');
})().catch(error=>{console.error(error);process.exit(1)});
