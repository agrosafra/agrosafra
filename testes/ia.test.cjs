// Limite e bloqueio da leitura de romaneio por IA (função lerDocumento) no emulador.
// Rodar: cd functions && npm ci && echo ANTHROPIC_API_KEY=x > .secret.local && echo ANTHROPIC_BASE_URL=http://127.0.0.1:9 > .env.local && cd ..
//        firebase emulators:exec --project demo-ia --only functions:default,firestore,auth "node testes/ia.test.cjs"  (apague os dois arquivos depois)
process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080';process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
const P='demo-ia',F=`http://127.0.0.1:5001/${P}/southamerica-east1/`;
const admin=require(require('path').join(__dirname,'../functions/node_modules/firebase-admin'));admin.initializeApp({projectId:P});const db=admin.firestore();
let pass=0,fail=0;const t=(n,c)=>{c?pass++:fail++;console.log(c?'ok  ':'FAIL',n)};
async function token(uid,email){await admin.auth().createUser({uid,email,emailVerified:true}).catch(()=>{});
 const ct=await admin.auth().createCustomToken(uid);
 const r=await (await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=x`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:ct,returnSecureToken:true})})).json();return r.idToken}
const call=async(fn,tok,data)=>{const x=await fetch(F+fn,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({data})});try{return JSON.parse(await x.text())}catch{return {http:x.status}}};
const mes=new Date(Date.now()-4*3600e3).toISOString().slice(0,7);
const ler=(tok,fid,doc='romaneio')=>call('lerDocumento',tok,{fid,imagem:'x',doc});
const uso=async d=>{const u=await db.doc(`usoIA/${d}_${mes}`).get();return u.exists?Number(u.get('leitura')||0):0};
(async()=>{
 const ana=await token('ana','ana@x.com'),func=await token('func','func@x.com'),beto=await token('beto','beto@x.com');
 for(const f of ['A1','A2','A3'])await db.doc(`fazendas/${f}`).set({dono:'ana',nome:f}),await db.doc(`fazendas/${f}/membros/ana`).set({uid:'ana',papel:'admin',abas:[]});
 await db.doc('fazendas/A1/membros/func').set({uid:'func',papel:'func',abas:['chuva']});
 await db.doc('fazendas/B/membros/beto').set({uid:'beto',papel:'admin',abas:[]});await db.doc('fazendas/B').set({dono:'beto'});
 await db.doc('assinaturas/ana').set({status:'teste',ate:Date.now()+86400e3});
 await db.doc('assinaturas/beto').set({status:'atrasada',ate:Date.now()-1000});
 let r=await ler(ana,'A1');t('IA fora do ar: erro e o uso é devolvido ('+r.error?.status+')',r.error&&r.error.status==='UNAVAILABLE');
 t('uso volta a 0 depois da falha',await uso('ana')===0);
 r=await ler(ana,'A1','nota');t('leitura de nota fiscal desligada',r.error&&r.error.status==='INVALID_ARGUMENT');
 for(const f of ['perguntarIA','usoIA']){r=await call(f,ana,{fid:'A1',pergunta:'oi'});t(`função ${f} não existe mais`,!r.result);}
 await db.doc(`usoIA/ana_${mes}`).set({leitura:79});
 r=await ler(ana,'A2');t('79 de 80: ainda lê (chega na IA)',r.error&&r.error.status==='UNAVAILABLE');
 await db.doc(`usoIA/ana_${mes}`).set({leitura:80});
 for(const f of ['A1','A2','A3']){r=await ler(ana,f);t(`80 de 80: cota acabou em todas as fazendas do dono (${f})`,r.error&&r.error.status==='RESOURCE_EXHAUSTED'&&/80 leituras/.test(r.error.message));}
 r=await ler(func,'A1');t('func sem aba Romaneios bloqueado',r.error&&r.error.status==='PERMISSION_DENIED');
 r=await ler(beto,'A1');t('outra fazenda bloqueada',r.error&&r.error.status==='PERMISSION_DENIED');
 r=await ler(beto,'B');t('vencido NÃO lê romaneio: '+r.error?.message,r.error&&r.error.status==='PERMISSION_DENIED'&&/vencido/.test(r.error.message));
 t('vencido não gasta cota',await uso('beto')===0);
 await db.doc('assinaturas/beto').set({status:'ativa',ate:Date.now()+86400e3});
 r=await ler(beto,'B');t('pagou: volta a ler',r.error&&r.error.status==='UNAVAILABLE');
 console.log(`\n${pass} ok, ${fail} falharam`);process.exit(fail?1:0)})();
