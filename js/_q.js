require('dotenv').config({path:'/app/backend/.env'});
const {MongoClient}=require('mongodb');
(async()=>{const c=await MongoClient.connect(process.env.RESELLER_DB_URL);
const dbs=(await c.db().admin().listDatabases()).databases.map(d=>d.name).filter(n=>!['admin','local','config'].includes(n));
let found=0;
for(const dn of dbs){const db=c.db(dn);
 for(const n of (await db.listCollections().toArray()).map(x=>x.name)){
  try{const cnt=await db.collection(n).estimatedDocumentCount();if(cnt>50000)continue;
   const docs=await db.collection(n).find({}).limit(5000).toArray();
   const hits=docs.filter(d=>/jonloor/i.test(JSON.stringify(d)));
   if(hits.length){found+=hits.length;console.log(`HIT ${dn}.${n} x${hits.length}`);hits.slice(0,3).forEach(d=>console.log('  ',JSON.stringify(d).replace(/"(pass|pin|token|secret|key|iv|tag)[^"]*":"[^"]*"/gi,'"$1":"***"').slice(0,260)));}
  }catch(e){}
 }}
console.log('total jonloor hits across cluster:',found);
// also local mongo
try{const l=await MongoClient.connect(process.env.MONGO_URL);const ldb=l.db(process.env.DB_NAME);
 let lf=0;for(const n of (await ldb.listCollections().toArray()).map(x=>x.name)){const docs=await ldb.collection(n).find({}).limit(3000).toArray();const hits=docs.filter(d=>/jonloor/i.test(JSON.stringify(d)));if(hits.length){lf+=hits.length;console.log('LOCAL HIT',n,hits.length)}}
 console.log('local jonloor hits:',lf);await l.close();}catch(e){console.log('local err',e.message)}
await c.close()})();
