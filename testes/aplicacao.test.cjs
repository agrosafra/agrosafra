// Aviso no celular quando uma aplicação é marcada como Realizada (função avisos-aplicacao) e avisos para qualquer conta.
// Rodar: cd functions-cobranca && npm ci && cd ..
//        firebase emulators:exec --project demo-apl --only functions:cobranca,firestore,auth "node testes/aplicacao.test.cjs"
// No emulador não há FCM: a função grava em avisosEmulador o que mandaria.
process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080';process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
const P='demo-apl',F=`http://127.0.0.1:5001/${P}/southamerica-east1/`;
const admin=require(require('path').join(__dirname,'../functions-cobranca/node_modules/firebase-admin'));admin.initializeApp({projectId:P});const db=admin.firestore();
let pass=0,fail=0;const t=(n,c)=>{c?pass++:fail++;console.log(c?'ok  ':'FAIL',n)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function token(uid,email){await admin.auth().createUser({uid,email,emailVerified:true,displayName:uid}).catch(()=>{});
 const ct=await admin.auth().createCustomToken(uid);
 const r=await (await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=x`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:ct,returnSecureToken:true})})).json();return r.idToken}
const call=async(fn,tok,data)=>{const x=await fetch(F+fn,{method:'POST',headers:{'content-type':'application/json',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify({data})});try{return JSON.parse(await x.text())}catch{return {http:x.status}}};
// Grava pelo REST do emulador como a pessoa (passa pelas regras). O emulador não manda quem gravou para o gatilho,
// então o teste grava o campo "por", como o app faz.
const grava=async(tok,path,campos)=>{const fields={};for(const[k,v]of Object.entries(campos))fields[k]=Array.isArray(v)?{arrayValue:{values:v.map(x=>typeof x==='string'?{stringValue:x}:{mapValue:{fields:Object.fromEntries(Object.entries(x).map(([a,b])=>[a,{stringValue:String(b)}]))}})}}:{stringValue:String(v)};
 const r=await fetch(`http://127.0.0.1:8080/v1/projects/${P}/databases/(default)/documents/${path}`,{method:'PATCH',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({fields})});if(!r.ok)console.log('grava',r.status,await r.text())};
async function avisos(){await sleep(4000);const s=await db.collection('avisosEmulador').get();const l=s.docs.map(d=>d.data()).filter(a=>a.tag&&a.tag.startsWith('aplic-'));await Promise.all(s.docs.map(d=>d.ref.delete()));return l}
(async()=>{
 const ana=await token('ana','ana@x.com'),func=await token('func','func@x.com'),chuva=await token('chuva','chuva@x.com'),emp=await token('emp','agrosafrax@gmail.com');
 await token('sup','sup@x.com');
 // Fazenda da Ana: funcionário com Aplicações, funcionário só de Chuva, suporte
 await db.doc('fazendas/Z').set({nome:'Zanoni',dono:'ana'});
 await db.doc('fazendas/Z/membros/ana').set({uid:'ana',email:'ana@x.com',nome:'Ana',papel:'admin',abas:[]});
 await db.doc('fazendas/Z/membros/func').set({uid:'func',email:'func@x.com',nome:'Zé do pulverizador',papel:'func',abas:['aplicacoes']});
 await db.doc('fazendas/Z/membros/chuva').set({uid:'chuva',email:'chuva@x.com',nome:'C',papel:'func',abas:['chuva']});
 await db.doc('fazendas/Z/membros/sup').set({uid:'sup',email:'sup@x.com',papel:'suporte',abas:[],ate:Date.now()+9e8,edita:true});
 await db.doc('fazendas/Z/talhoes/t1').set({nome:'T1'});await db.doc('fazendas/Z/talhoes/t2').set({nome:'T2'});
 // Avisos ligados: qualquer conta pode ligar agora
 let r;
 for(const[n,tk]of [['ana',ana],['func',func],['chuva',chuva],['emp',emp]]){r=await call('avisos-ligar',tk,{token:'tok-'+n+'-'+'x'.repeat(30),aparelho:'Android'});t(`${n} liga avisos`,r.result&&r.result.ok)}
 await db.doc('avisosAparelhos/sup').set({token:'tok-sup-'+'x'.repeat(30),uid:'sup',email:'sup@x.com'});
 await avisos();
 // Funcionário marca uma planejada como realizada
 await db.doc('fazendas/Z/manejos/m1').set({tipo:'Pulverização',classe:'Fungicida',status:'planejado',data:'2026-12-15',talhoes:['t1','t2'],produtos:[{nome:'Fox Xpro',dose:'0,5',unid:'L/ha'}]});
 t('aplicação planejada não avisa',(await avisos()).length===0);
 await grava(func,'fazendas/Z/manejos/m1?updateMask.fieldPaths=status&updateMask.fieldPaths=por',{status:'realizado',por:'func'});
 let l=await avisos();const a=l[0]||{};
 t('marcar Realizada avisa uma vez',l.length===1);
 t('vai para a dona (admin), não para quem marcou, nem Chuva, nem suporte, nem empresa',JSON.stringify((a.uids||[]).sort())==='["ana"]');
 t('título com a fazenda',a.titulo==='Aplicação realizada · Zanoni');
 t('corpo com talhões, tipo, produto, data e quem marcou',/Talhões T1, T2/.test(a.corpo)&&/Fungicida/.test(a.corpo)&&/Fox Xpro 0,5 L\/ha/.test(a.corpo)&&/15\/12/.test(a.corpo)&&/por Zé do pulverizador/.test(a.corpo));
 t('link abre a fazenda em Aplicações',/\?fazenda=Z#aplicacoes$/.test(a.url));
 // Editar a realizada não avisa de novo
 await grava(func,'fazendas/Z/manejos/m1?updateMask.fieldPaths=obs&updateMask.fieldPaths=por',{obs:'vento fraco',por:'func'});
 t('editar realizada não avisa de novo',(await avisos()).length===0);
 // A dona lança já realizada: avisa o funcionário com Aplicações
 await grava(ana,'fazendas/Z/manejos/m2',{tipo:'Dessecação',status:'realizado',data:'2026-12-14',talhoes:['t1'],por:'ana'});
 l=await avisos();t('lançar já realizada avisa o funcionário com Aplicações',l.length===1&&JSON.stringify(l[0].uids)==='["func"]'&&/^Talhão T1/.test(l[0].corpo));
 // Plantio/colheita não é aplicação
 await grava(ana,'fazendas/Z/manejos/m3',{tipo:'Colheita',status:'realizado',data:'2026-12-14'});
 t('colheita não avisa',(await avisos()).length===0);
 // Teste de cliente vai só para os aparelhos dele; avisos da empresa só para a empresa
 await db.collection('avisosEmulador').get().then(s=>Promise.all(s.docs.map(d=>d.ref.delete())));
 r=await call('avisos-testar',chuva,{});t('cliente testa: só o próprio aparelho',r.result&&r.result.enviados===1);
 r=await call('avisos-testar',emp,{});t('empresa testa: só os aparelhos da empresa',r.result&&r.result.enviados===1);
 const ts=(await db.collection('avisosEmulador').get()).docs.map(d=>d.data().uids.join());
 t('nenhum aviso da empresa foi para cliente',ts.includes('chuva')&&ts.includes('emp')&&ts.length===2);
 r=await call('avisos-ligar',null,{token:'x'.repeat(40)});t('sem login não liga',r.error&&r.error.status==='UNAUTHENTICATED');
 console.log(`\n${pass} ok, ${fail} falharam`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
