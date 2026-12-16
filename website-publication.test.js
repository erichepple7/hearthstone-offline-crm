const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{test}=require('node:test');
const source=fs.readFileSync('./cloud-sync.js','utf8'),context={};vm.createContext(context);vm.runInContext(source.slice(0,source.indexOf('const firebaseConfig')),context);vm.runInContext(source.split('\n').find(line=>line.startsWith('function publicListingSafe')),context);
const records=(listings,transactions)=>context.websitePublicationRecords({tables:{listings,transactions}});
test('reported pending properties have photos MLS and public price without private terms',()=>{
 for(const [id,address,mls,price] of [[1,'33 Palm Ridge Road, Miramar Beach, FL 32550','994511',1070000],[2,'8867 Baypine Drive, Miramar Beach, FL 32550','1016247',1195000]]){
 const tx={id,property:address,status:'Under Contract',website_pending:true,contract_price:5,notes:'private',buyer_id:123},pub=context.publicListingSafe(records([],[tx])[0],{tables:{}});
 assert.equal(pub.mls,mls);assert.equal(pub.current_price,price);assert.ok(pub.hero_image_url.startsWith('https://'));assert.equal(pub.status,'Pending');for(const key of ['contract_price','buyer_id','notes'])assert.equal(pub[key],undefined);
 }
});
test('abbreviations deduplicate and preserve current CRM data',()=>{
 const listing={id:4,address:'8867 Baypine Dr, Miramar Beach, FL 32550',current_price:1200000,mls:'local'},tx={id:7,property:'8867 Baypine Drive, Miramar Beach, Florida 32550',website_pending:true,status:'Contingent'};
 const rows=records([listing],[tx,{...tx,id:8}]);assert.equal(rows.length,1);assert.equal(rows[0].id,4);assert.equal(rows[0].current_price,1200000);assert.equal(rows[0].mls,'local');assert.equal(listing.status,undefined);
});
test('future unlinked transactions use explicit public fields and never contract price',()=>{
 const tx={id:8,property:'8 Other Road',website_pending:true,status:'Under Contract',website_mls:'1234',website_list_price:900000,website_photo_url:'https://example.com/photo.jpg',contract_price:850000};
 const row=records([],[tx])[0];assert.equal(row.current_price,900000);assert.equal(row.mls,'1234');assert.equal(row.hero_image_url,tx.website_photo_url);assert.equal(row.contract_price,undefined);delete tx.website_list_price;assert.ok(!records([],[tx])[0].current_price);
});
test('closed and unselected transactions are excluded and different units do not merge',()=>{
 assert.equal(records([],[{id:1,property:'1 Road',status:'Closed',website_pending:true},{id:2,property:'2 Road',status:'Under Contract',website_pending:false}]).length,0);assert.equal(context.websiteAddressMatches('1 Beach Club Dr #405','1 Beach Club Drive #305'),false);
});
