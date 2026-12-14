// Aba Sugestões (função sugestoes do codebase cobranca) no emulador.
// Rodar: cd functions-cobranca && npm ci && cd ..
//        firebase emulators:exec --project demo-sug --only functions:cobranca,firestore,auth "node testes/sugestoes.test.cjs"
process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080';process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
const P='demo-sug',F=`http://127.0.0.1:5001/${P}/southamerica-east1/`;
const admin=require(require('path').join(__dirname,'../functions-cobranca/node_modules/firebase-admin'));admin.initializeApp({projectId:P});const db=admin.firestore();
let pass=0,fail=0;const t=(n,c)=>{c?pass++:fail++;console.log(c?'ok  ':'FAIL',n)};
async function token(uid,email,ver=true){await admin.auth().createUser({uid,email,emailVerified:ver,displayName:uid}).catch(()=>{});
 const ct=await admin.auth().createCustomToken(uid);
 const r=await (await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=x`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:ct,returnSecureToken:true})})).json();return r.idToken}
const call=async(tok,data)=>{const x=await fetch(F+'sugestoes',{method:'POST',headers:{'content-type':'application/json',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify({data})});try{return JSON.parse(await x.text())}catch{return {http:x.status}}};
const st=r=>r&&r.error&&r.error.status;
(async()=>{
 const ana=await token('ana','ana@x.com'),beto=await token('beto','beto@x.com'),nv=await token('nv','nv@x.com',false),emp=await token('emp','agrosafrax@gmail.com');
 let r=await call(ana,{acao:'enviar',tipo:'melhoria',aba:'Custos',texto:'Queria exportar custos para Excel',fazenda:'Fazenda A'});
 t('cliente envia sugestão',r.result&&r.result.ok);const id=r.result&&r.result.id;
 const d=(await db.doc('sugestoes/'+id).get()).data()||{};
 t('grava com dono, e-mail, situação nova',d.uid==='ana'&&d.email==='ana@x.com'&&d.status==='nova'&&d.tipo==='melhoria'&&d.fazenda==='Fazenda A');
 r=await call(beto,{acao:'enviar',tipo:'xpto',texto:'Mapa mais rápido'});t('tipo inválido vira ideia',r.result&&(await db.doc('sugestoes/'+r.result.id).get()).get('tipo')==='ideia');
 r=await call(ana,{acao:'enviar',texto:'  '});t('texto vazio recusado',st(r)==='INVALID_ARGUMENT');
 r=await call(null,{acao:'enviar',texto:'oi oi oi'});t('sem login recusado',st(r)==='UNAUTHENTICATED');
 r=await call(nv,{acao:'enviar',texto:'oi oi oi'});t('e-mail não confirmado recusado',st(r)==='UNAUTHENTICATED');
 r=await call(ana,{acao:'minhas'});t('cliente vê só as próprias',r.result&&r.result.sugestoes.length===1&&r.result.sugestoes[0].id===id);
 r=await call(beto,{acao:'minhas'});t('outro cliente NÃO vê a sugestão da Ana',r.result&&r.result.sugestoes.every(s=>s.id!==id));
 for(const a of ['painel','salvar']){r=await call(beto,{acao:a,id,status:'feita'});t(`cliente NÃO usa ${a}`,st(r)==='PERMISSION_DENIED');}
 r=await call(emp,{acao:'painel'});t('empresa vê todas',r.result&&r.result.sugestoes.length===2);
 r=await call(emp,{acao:'salvar',id,status:'planejada',resposta:'Boa ideia, vamos fazer!',nota:'interno'});t('empresa responde',r.result&&r.result.ok);
 r=await call(emp,{acao:'salvar',id,status:'xx'});t('situação inválida recusada',st(r)==='INVALID_ARGUMENT');
 r=await call(ana,{acao:'minhas'});const m=r.result&&r.result.sugestoes[0];
 t('cliente vê a resposta e a situação',m&&m.status==='planejada'&&m.resposta==='Boa ideia, vamos fazer!'&&m.respondido>0);
 t('cliente NÃO vê a anotação interna nem e-mail',m&&!('nota' in m)&&!('email' in m)&&!('uid' in m));
 for(let i=0;i<9;i++)await call(ana,{acao:'enviar',texto:'sugestão '+i});
 r=await call(ana,{acao:'enviar',texto:'mais uma'});t('limite de 10 por dia',st(r)==='RESOURCE_EXHAUSTED');
 r=await call(emp,{acao:'salvar',id,excluir:true});t('empresa exclui',r.result&&r.result.ok&&!(await db.doc('sugestoes/'+id).get()).exists);
 console.log(`\n${pass} ok, ${fail} falharam`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
