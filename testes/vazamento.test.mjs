// Testes de vazamento entre clientes: alguém de fora (ou de outra fazenda) tentando ver ou mexer nos dados de outra fazenda.
// Rodar: firebase emulators:exec --project demo-lavoura --only firestore,storage "node testes/vazamento.test.mjs"
import {initializeTestEnvironment,assertSucceeds as ok,assertFails as no} from '@firebase/rules-unit-testing';
import {doc,setDoc,getDoc,getDocs,deleteDoc,updateDoc,collection,collectionGroup,query,where,writeBatch} from 'firebase/firestore';
import {ref,uploadBytes,getBytes,listAll,deleteObject} from 'firebase/storage';
import fs from 'fs';
const env=await initializeTestEnvironment({projectId:'demo-vazamento',firestore:{rules:fs.readFileSync(new URL('../firestore.rules',import.meta.url),'utf8'),host:'127.0.0.1',port:8080},storage:{rules:fs.readFileSync(new URL('../storage.rules',import.meta.url),'utf8'),host:'127.0.0.1',port:9199}});
const U=(uid,email,ver=true)=>env.authenticatedContext(uid,{email,email_verified:ver});
const ana=U('ana','ana@x.com'),beto=U('beto','beto@x.com'),func=U('func','func@x.com'),nv=U('nv','nv@x.com',false),anon=env.unauthenticatedContext();
const D=c=>c.firestore(),S=c=>c.storage();
let pass=0,fail=0;const t=async(n,p)=>{try{await p;pass++;console.log('ok  ',n)}catch(e){fail++;console.log('FAIL',n,String(e.message).slice(0,160))}};
const png=new Uint8Array([137,80,78,71]);

// Preparação (sem regras): fazenda A da Ana com funcionário só de Chuva; fazenda B do Beto; dados internos do sistema
await env.withSecurityRulesDisabled(async c=>{const d=c.firestore(),s=c.storage();
 await setDoc(doc(d,'fazendas/A'),{nome:'A',dono:'ana'});
 await setDoc(doc(d,'fazendas/A/membros/ana'),{uid:'ana',email:'ana@x.com',papel:'admin',abas:[]});
 await setDoc(doc(d,'fazendas/A/membros/func'),{uid:'func',email:'func@x.com',papel:'func',abas:['chuva']});
 await setDoc(doc(d,'fazendas/A/custos/c1'),{valor:1000});
 await setDoc(doc(d,'fazendas/A/receitas/r1'),{valor:5000});
 await setDoc(doc(d,'fazendas/A/notas/n1'),{numero:'1'});
 await setDoc(doc(d,'fazendas/A/uso/2026-12'),{ia:3});
 await setDoc(doc(d,'fazendas/A/convites/zeca@x.com'),{email:'zeca@x.com',papel:'func',abas:['chuva']});
 await setDoc(doc(d,'fazendas/B'),{nome:'B',dono:'beto'});
 await setDoc(doc(d,'fazendas/B/membros/beto'),{uid:'beto',email:'beto@x.com',papel:'admin',abas:[]});
 await setDoc(doc(d,'assinaturas/ana'),{status:'ativa',ate:Date.now()+9e9,valor:59.9,ultimoPagamento:{valor:59.9,forma:'PIX'}});
 await setDoc(doc(d,'assinaturas/beto'),{status:'teste',ate:Date.now()+9e9});
 await setDoc(doc(d,'assinaturas/ana/privado/asaas'),{customer:'cus_1',subscription:'sub_1'});
 for(const p of ['contatos/k1','visitasDia/2026-12-13','avisosAparelhos/x','avisosInstalou/ana','planos/A','config/cobranca','asaasEventos/e1','contatosLimite/h','usoIA/ana_2026-12','sugestoes/s1','sugestoesLimite/ana'])await setDoc(doc(d,p),{x:1});
 await uploadBytes(ref(s,'fazendas/A/arquivos/nota.jpg'),png);
});

// 1. Pessoa de outra fazenda (Beto) tentando a fazenda A
await t('outra fazenda NÃO lê a fazenda A',no(getDoc(doc(D(beto),'fazendas/A'))));
for(const c of ['custos','receitas','notas','talhoes','safras','chuvas','membros','convites','uso','acessos'])
 await t(`outra fazenda NÃO lista ${c} de A`,no(getDocs(collection(D(beto),'fazendas/A/'+c))));
await t('outra fazenda NÃO grava custo em A',no(setDoc(doc(D(beto),'fazendas/A/custos/x'),{valor:1})));
await t('outra fazenda NÃO apaga custo de A',no(deleteDoc(doc(D(beto),'fazendas/A/custos/c1'))));
await t('outra fazenda NÃO se põe como membro de A',no(setDoc(doc(D(beto),'fazendas/A/membros/beto'),{uid:'beto',email:'beto@x.com',papel:'admin',abas:[]})));
await t('outra fazenda NÃO se põe como membro de A (lote mudando o dono)',no((()=>{const b=writeBatch(D(beto));b.set(doc(D(beto),'fazendas/A'),{nome:'A',dono:'beto'});b.set(doc(D(beto),'fazendas/A/membros/beto'),{uid:'beto',email:'beto@x.com',papel:'admin',abas:[]});return b.commit()})()));
await t('outra fazenda NÃO cria convite para si em A',no(setDoc(doc(D(beto),'fazendas/A/convites/beto@x.com'),{email:'beto@x.com',papel:'admin',abas:[]})));
await t('outra fazenda NÃO apaga a fazenda A',no(deleteDoc(doc(D(beto),'fazendas/A'))));
await t('outra fazenda NÃO muda nome de A',no(updateDoc(doc(D(beto),'fazendas/A'),{nome:'hack'})));
// 2. Buscas "em todas as fazendas"
await t('NÃO lista todas as fazendas',no(getDocs(collection(D(beto),'fazendas'))));
for(const c of ['custos','receitas','talhoes','notas','uso'])
 await t(`NÃO busca ${c} de todas as fazendas`,no(getDocs(collectionGroup(D(beto),c))));
await t('NÃO lista membros de todas as fazendas',no(getDocs(collectionGroup(D(beto),'membros'))));
await t('NÃO busca membro de outra pessoa',no(getDocs(query(collectionGroup(D(beto),'membros'),where('uid','==','ana')))));
await t('NÃO lista convites de todas as fazendas',no(getDocs(collectionGroup(D(beto),'convites'))));
await t('NÃO busca convite de outra pessoa',no(getDocs(query(collectionGroup(D(beto),'convites'),where('email','==','zeca@x.com')))));
// 3. Assinaturas e dados de pagamento
await t('NÃO lista as assinaturas de todos os clientes',no(getDocs(collection(D(beto),'assinaturas'))));
await t('NÃO busca assinantes pagantes',no(getDocs(query(collection(D(beto),'assinaturas'),where('status','==','ativa')))));
await t('dono lê a própria assinatura',ok(getDoc(doc(D(ana),'assinaturas/ana'))));
await t('funcionário lê a situação da assinatura do dono (aviso de somente leitura)',ok(getDoc(doc(D(func),'assinaturas/ana'))));
await t('NÃO lê os dados do Asaas',no(getDoc(doc(D(ana),'assinaturas/ana/privado/asaas'))));
await t('NÃO busca dados do Asaas de todos',no(getDocs(collectionGroup(D(beto),'privado'))));
await t('NÃO grava a própria assinatura',no(setDoc(doc(D(beto),'assinaturas/beto'),{status:'ativa',ate:9e15})));
// 4. Coleções internas (marketing, avisos, cobrança): ninguém pelo app, nem a conta da empresa
const emp=U('emp','agrosafrax@gmail.com');
for(const p of ['contatos/k1','visitasDia/2026-12-13','avisosAparelhos/x','avisosInstalou/ana','planos/A','config/cobranca','asaasEventos/e1','contatosLimite/h','usoIA/ana_2026-12','sugestoes/s1','sugestoesLimite/ana']){
 const c=p.split('/')[0];
 await t(`NÃO lê ${c}`,no(getDoc(doc(D(emp),p))));
 await t(`NÃO lista ${c}`,no(getDocs(collection(D(beto),c))));
 await t(`NÃO grava ${c}`,no(setDoc(doc(D(emp),p),{x:2})));
}
// 5. Sem login ou e-mail não confirmado
await t('sem login NÃO lê fazenda',no(getDoc(doc(D(anon),'fazendas/A'))));
await t('sem login NÃO lê assinatura',no(getDoc(doc(D(anon),'assinaturas/ana'))));
await t('e-mail não confirmado NÃO lê assinatura',no(getDoc(doc(D(nv),'assinaturas/ana'))));
// 6. Funcionário com só a aba Chuva
await t('func NÃO lê custos',no(getDocs(collection(D(func),'fazendas/A/custos'))));
await t('func NÃO lê notas',no(getDocs(collection(D(func),'fazendas/A/notas'))));
await t('func NÃO lê equipe',no(getDocs(collection(D(func),'fazendas/A/membros'))));
await t('func NÃO lê convites',no(getDocs(collection(D(func),'fazendas/A/convites'))));
await t('func NÃO se dá mais abas',no(updateDoc(doc(D(func),'fazendas/A/membros/func'),{abas:['chuva','custos']})));
await t('func NÃO vira admin',no(updateDoc(doc(D(func),'fazendas/A/membros/func'),{papel:'admin'})));
await t('func NÃO grava o uso da IA',no(setDoc(doc(D(func),'fazendas/A/uso/2026-12'),{ia:0})));
await t('func NÃO convida ninguém',no(setDoc(doc(D(func),'fazendas/A/convites/x@x.com'),{email:'x@x.com',papel:'admin',abas:[]})));
// 7. Arquivos (fotos, notas, áudios)
await t('outra fazenda NÃO baixa arquivo de A',no(getBytes(ref(S(beto),'fazendas/A/arquivos/nota.jpg'))));
await t('outra fazenda NÃO lista arquivos de A',no(listAll(ref(S(beto),'fazendas/A/arquivos'))));
await t('outra fazenda NÃO envia arquivo para A',no(uploadBytes(ref(S(beto),'fazendas/A/arquivos/x.jpg'),png)));
await t('outra fazenda NÃO apaga arquivo de A',no(deleteObject(ref(S(beto),'fazendas/A/arquivos/nota.jpg'))));
await t('sem login NÃO baixa arquivo',no(getBytes(ref(S(anon),'fazendas/A/arquivos/nota.jpg'))));
await t('NÃO envia arquivo fora da pasta da fazenda',no(uploadBytes(ref(S(beto),'publico/x.html'),png)));
await t('func NÃO lista todos os arquivos da fazenda (só abre os das abas dele)',no(listAll(ref(S(func),'fazendas/A/arquivos'))));
await t('dono lista os arquivos (para excluir a fazenda)',ok(listAll(ref(S(ana),'fazendas/A/arquivos'))));
await t('func ainda abre um arquivo pelo endereço',ok(getBytes(ref(S(func),'fazendas/A/arquivos/nota.jpg'))));

console.log(`\n${pass} ok, ${fail} falharam`);await env.cleanup();process.exit(fail?1:0);
