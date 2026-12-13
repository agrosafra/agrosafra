// Limite e bloqueio da IA (funções lerDocumento, usoIA, perguntarIA) no emulador.
// Rodar: cd functions && npm ci && echo ANTHROPIC_API_KEY=x > .secret.local && echo ANTHROPIC_BASE_URL=http://127.0.0.1:9 > .env.local && cd ..
//        firebase emulators:exec --project demo-ia --only functions:default,firestore,auth "node testes/ia.test.cjs"  (apague os dois arquivos depois)
process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080';process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
const P='demo-ia',F=`http://127.0.0.1:5001/${P}/southamerica-east1/`;
const admin=require(require('path').join(__dirname,'../functions/node_modules/firebase-admin'));admin.initializeApp({projectId:P});const db=admin.firestore();
let pass=0,fail=0;const t=(n,c)=>{c?pass++:fail++;console.log(c?'ok  ':'FAIL',n)};
async function token(uid,email){await admin.auth().createUser({uid,email,emailVerified:true}).catch(()=>{});
 const ct=await admin.auth().createCustomToken(uid);
 const r=await (await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=x`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:ct,returnSecureToken:true})})).json();return r.idToken}
const call=async(fn,tok,data)=>{const r=await (await fetch(F+fn,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({data})})).json();return r};
const mes=new Date(Date.now()-4*3600e3).toISOString().slice(0,7);
(async()=>{
 const ana=await token('ana','ana@x.com'),func=await token('func','func@x.com'),beto=await token('beto','beto@x.com');
 for(const f of ['A1','A2','A3'])await db.doc(`fazendas/${f}`).set({dono:'ana',nome:f}),await db.doc(`fazendas/${f}/membros/ana`).set({uid:'ana',papel:'admin',abas:[]});
 await db.doc('fazendas/A1/membros/func').set({uid:'func',papel:'func',abas:['chuva']});
 await db.doc('fazendas/B/membros/beto').set({uid:'beto',papel:'admin',abas:[]});await db.doc('fazendas/B').set({dono:'beto'});
 await db.doc('assinaturas/ana').set({status:'teste',ate:Date.now()+86400e3});
 await db.doc('assinaturas/beto').set({status:'atrasada',ate:Date.now()-1000});
 await db.doc('planos/ana').set({iaCota:2,leituraCota:1});
 let r=await call('usoIA',ana,{fid:'A1'});t('uso começa em 0 de 2 '+JSON.stringify(r.result),r.result&&r.result.usadas===0&&r.result.cota===2);
 r=await call('perguntarIA',ana,{fid:'A1',pergunta:'oi'});t('IA fora do ar devolve o uso ('+r.error?.status+')',r.error&&r.error.status==='UNAVAILABLE');
 r=await call('usoIA',ana,{fid:'A2'});t('uso volta a 0 depois da falha',r.result&&r.result.usadas===0);
 await db.doc(`usoIA/ana_${mes}`).set({ia:2,leitura:1});
 for(const f of ['A1','A2','A3']){r=await call('perguntarIA',ana,{fid:f,pergunta:'oi'});t(`cota acabou vale em todas as fazendas do dono (${f})`,r.error&&r.error.status==='RESOURCE_EXHAUSTED');}
 r=await call('lerDocumento',ana,{fid:'A2',imagem:'x',doc:'romaneio'});t('cota de leituras acabou',r.error&&r.error.status==='RESOURCE_EXHAUSTED'&&/leituras/.test(r.error.message));
 r=await call('perguntarIA',func,{fid:'A1',pergunta:'oi'});t('func sem aba IA bloqueado',r.error&&r.error.status==='PERMISSION_DENIED');
 r=await call('perguntarIA',beto,{fid:'A1',pergunta:'oi'});t('outra fazenda bloqueada',r.error&&r.error.status==='PERMISSION_DENIED');
 r=await call('perguntarIA',beto,{fid:'B',pergunta:'oi'});t('vencido NÃO usa a IA: '+r.error?.message,r.error&&r.error.status==='PERMISSION_DENIED'&&/vencido/.test(r.error.message));
 r=await call('lerDocumento',beto,{fid:'B',imagem:'x',doc:'nota'});t('vencido NÃO lê nota por IA',r.error&&/vencido/.test(r.error.message));
 r=await call('usoIA',beto,{fid:'B'});t('vencido: tela da IA recebe o aviso',r.error&&/vencido/.test(r.error.message));
 const u=await db.doc(`usoIA/beto_${mes}`).get();t('vencido não gasta cota',!u.exists);
 await db.doc('assinaturas/beto').set({status:'ativa',ate:Date.now()+86400e3});
 r=await call('usoIA',beto,{fid:'B'});t('pagou: volta a usar (30 por mês)',r.result&&r.result.cota===30);
 console.log(`\n${pass} ok, ${fail} falharam`);process.exit(fail?1:0)})();
