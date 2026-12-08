const {chromium}=require('playwright-core');let ERRS=[],PG=null;const fs=require('fs'),path=require('path');
const PUB='/mnt/project-files/app-fazenda-v2/public',NM='/tmp/emu/node_modules';
const CFG=`window.FIREBASE_CONFIG={apiKey:'fake-key',authDomain:'demo-lavoura.firebaseapp.com',projectId:'demo-lavoura',storageBucket:'demo-lavoura.appspot.com',appId:'1:1:web:1',emulador:true,iaRomaneio:true};`;
const tile=fs.readFileSync('/tmp/pwt/sat.jpg');
async function route(ctx){
 await ctx.route(/.*/,async r=>{const u=new URL(r.request().url());
  if(u.hostname==='app.test'){if(u.pathname.endsWith('config.js'))return r.fulfill({body:CFG,contentType:'text/javascript'});if(u.pathname==='/')return r.fulfill({body:fs.readFileSync(PUB+'/index.html','utf8').replace("const V='11.0.2'","const V='13.4.0'"),contentType:'text/html'});const f=path.join(PUB,u.pathname);return fs.existsSync(f)?r.fulfill({path:f}):r.fulfill({status:404})}
  if(u.hostname==='www.gstatic.com'){const f=path.join(NM,'firebase',path.basename(u.pathname));return r.fulfill({path:f,contentType:'text/javascript'})}
  if(u.hostname==='unpkg.com'){return r.fulfill({path:path.join(NM,'leaflet/dist',path.basename(u.pathname))})}
  if(/arcgis/.test(u.hostname))return r.fulfill({body:tile,contentType:'image/jpeg'});
  if(/fonts\.(googleapis|gstatic)/.test(u.hostname))return r.fulfill({body:'',contentType:'text/css'});
  return r.continue()});
}
const verify=async email=>{const j=await (await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-lavoura/oobCodes')).json();const c=j.oobCodes.filter(x=>x.email===email&&x.requestType==='VERIFY_EMAIL').pop();await fetch(c.oobLink)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function signup(p,nome,email){await p.goto('http://app.test/');await p.waitForSelector('[data-amode=criar]',{timeout:30000});await p.click('[data-amode=criar]');
 await p.fill('[name=nome]',nome);await p.fill('[name=email]',email);await p.fill('[name=senha]','segredo123');await p.fill('[name=senha2]','segredo123');await p.click('[data-auth] .btn.pri');
 await p.waitForSelector('[data-aact=jaConfirmei]',{timeout:15000});await verify(email);await p.click('[data-aact=jaConfirmei]');}
(async()=>{const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--disable-features=PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks']});const out=[];
 const ctxA=await b.newContext({viewport:{width:1280,height:900}});await route(ctxA);const A=await ctxA.newPage();const errs=ERRS;PG=A;A.on('requestfailed',r=>errs.push('REQFAIL '+r.url().slice(0,120)));A.on('pageerror',e=>errs.push('A '+e.message));A.on('console',m=>{if(m.type()==='error')errs.push('A console '+m.text().slice(0,200))});
 await A.goto('http://app.test/');await A.waitForSelector('#auth:not([hidden])',{timeout:30000});await A.screenshot({path:'/tmp/pwt/v2-login.png'});
 await signup(A,'Danilo','dono@x.com');
 await A.waitForSelector('#fFarm0',{timeout:20000});out.push('dono entrou e vê cadastro de fazenda');
 await A.click('[data-act=sample]');for(let i=0;i<8;i++){await sleep(1000);out.push('t'+i+' '+await A.$eval('#toast',t=>t.textContent))}console.log(out.join('\n'));
 await A.evaluate(()=>location.hash='inicio');await sleep(1500);await A.screenshot({path:'/tmp/pwt/v2-inicio.png'});
 out.push('polígonos no mapa: '+await A.$$eval('.leaflet-interactive',x=>x.length));
 await A.evaluate(()=>location.hash='mapa');await sleep(1200);
 const pg=await A.$$('.leaflet-interactive');if(pg[1])await pg[1].click({force:true});await sleep(800);await A.screenshot({path:'/tmp/pwt/v2-mapa.png'});
 out.push('talhão selecionado: '+await A.$eval('main',m=>m.querySelector('.card h2')?.textContent||'-'));
 await A.evaluate(()=>location.hash='fazenda');await sleep(800);await A.click('[data-act=convidar]');await A.fill('.sheet [name=email]','Func@X.com');await A.click('.sheet .btn.pri');await sleep(1500);
 out.push('mensagem de convite: '+await A.$eval('.sheet textarea',t=>t.value).catch(()=>'-'));await A.click('.sheet [data-close]').catch(()=>{});await sleep(500);
 await A.screenshot({path:'/tmp/pwt/v2-equipe.png',fullPage:true});
 const ctxB=await b.newContext({viewport:{width:390,height:844}});await route(ctxB);const B=await ctxB.newPage();B.on('pageerror',e=>errs.push('B '+e.message));
 await signup(B,'Zé','func@x.com');await sleep(4000);
 out.push('nav do funcionário: '+await B.$$eval('#nav a:not([hidden])',a=>a.map(x=>x.dataset.v).join(',')));
 await B.screenshot({path:'/tmp/pwt/v2-func-inicio.png'});
 await B.evaluate(()=>location.hash='custos');await sleep(600);out.push('func em #custos vê: '+await B.$eval('main h1',h=>h.textContent));
 await B.evaluate(()=>location.hash='chuva');await sleep(600);await B.screenshot({path:'/tmp/pwt/v2-func-chuva.png'});
 out.push('func vê chuvas: '+await B.$$eval('main tbody tr, main .clk',x=>x.length));
 await A.reload();await sleep(4000);await A.evaluate(()=>location.hash='fazenda');await sleep(1000);
 const ms=await A.$$('[data-act=membro]');for(const m of ms){if((await m.textContent()).includes('func@x.com')){await m.click();break}}
 await sleep(400);await A.check('.sheet input[value=custos]');await A.click('.sheet .btn.pri');await sleep(2500);
 out.push('nav do funcionário depois: '+await B.$$eval('#nav a:not([hidden])',a=>a.map(x=>x.dataset.v).join(',')));
 await B.evaluate(()=>location.hash='custos');await sleep(1500);out.push('func custos linhas: '+await B.$$eval('main tbody tr',x=>x.length));
 await A.evaluate(()=>location.hash='visitas');await sleep(600);await A.click('main [data-act=visita]');await sleep(300);await A.fill('.sheet [name=texto]','Teste de foto');out.push('autor pré-preenchido: '+await A.$eval('.sheet [name=autor]',x=>x.value));
 const ins=await A.$$('.sheet [data-up]');await ins[1].setInputFiles('/tmp/pwt/f.jpg');await ins[2].setInputFiles('/tmp/pwt/a.m4a');await sleep(3000);await A.click('.sheet .btn.pri');await sleep(1500);
 await A.$eval('main .pics img',i=>i.scrollIntoView());await sleep(1500);const srcs=await A.$$eval('main .pics img',x=>x.map(i=>i.naturalWidth+' '+i.src));out.push('fotos na visita: '+srcs.join(' | '));console.log('SRCS',srcs);await A.screenshot({path:'/tmp/pwt/v2-visita.png'});
 await A.evaluate(()=>location.hash='romaneios');await sleep(500);
 await A.setInputFiles('#romIn','/tmp/pwt/f.jpg');await sleep(6000);out.push('romaneio form: '+await A.$eval('.sheet h2',h=>h.textContent).catch(()=>'-')+' / toast: '+await A.$eval('#toast',t=>t.textContent));
 await A.keyboard.press('Escape');
 await A.setViewportSize({width:390,height:844});await A.evaluate(()=>location.hash='mapa');await sleep(1200);await A.screenshot({path:'/tmp/pwt/v2-cel-mapa.png'});
 await A.evaluate(()=>location.hash='fazenda');await sleep(500);await A.click('[data-act=sair]');await sleep(1500);out.push('após sair, login visível: '+await A.$eval('#auth',a=>!a.hidden));
 console.log(out.join('\n'));console.log('ERROS',errs);await b.close()})().catch(async e=>{console.error('TESTE QUEBROU',e.message.split('\n')[0]);console.log('ERROS',ERRS);if(PG){await PG.screenshot({path:'/tmp/pwt/v2-fail.png'}).catch(()=>{});console.log('STATUS',await PG.$eval('#status',x=>x.textContent).catch(()=>'-'),await PG.$eval('main',x=>x.innerText.slice(0,300)).catch(()=>'-'))}process.exit(1)});
