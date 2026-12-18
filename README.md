# AgroSafra · Gestão de Fazendas (versão com login)

App de gestão da fazenda: custos, mapa com satélite, safras, manejo, diesel, chuva, visitas do agrônomo, romaneios (leitura por IA) e conciliação bancária. Funciona no PC e no celular, com contas por e-mail: administradores veem tudo, funcionários só as abas liberadas.

## Como é feito
- `public/index.html`: o app inteiro (HTML + JS, sem etapa de build). Mapa com Leaflet e imagens de satélite Esri World Imagery.
- `public/config.js`: dados públicos do projeto Firebase (gerado pelo GitHub Actions a partir dos segredos).
- `firestore.rules` e `storage.rules`: quem pode ler e alterar o quê (por fazenda, papel e aba).
- `functions/index.js`: função `lerDocumento`, que manda a foto do romaneio ou da nota fiscal para o Claude e devolve os dados para conferir.
- `.github/workflows/deploy.yml`: publica tudo a cada mudança na branch `main`.

## Dados
```
fazendas/{fid}                    nome, municipio, area, tanque, dono
fazendas/{fid}/membros/{uid}      uid, email, nome, papel (admin|func), abas[]
fazendas/{fid}/convites/{email}   email, papel, abas[], fazenda, por
fazendas/{fid}/{talhoes|safras|manejos|custos|diesel|chuvas|visitas|extrato|romaneios|receitas|contas|maquinas|insumos|estoque}/{id}
Storage: fazendas/{fid}/arquivos/*  (fotos, áudios, vídeos)
```
Abas: inicio, mapa, safras, manejo, custos, financeiro (receitas e contas bancárias), diesel, maquinas (fotos no Storage), aplicacoes (grava em manejos), estoque (insumos + estoque), chuva, visitas, romaneios, indicadores (só leitura: usa os dados das outras abas que a pessoa pode ver; R$ só com a aba custos), banco. Talhões e safras são visíveis para todos da fazenda; quem não tem a aba Custos não vê valores em reais.

## Configuração (uma vez)
1. **Firebase** (console.firebase.google.com): criar projeto, mudar para o plano **Blaze** (precisa para Storage e para a função; o uso da fazenda cabe no gratuito).
   - Authentication > Método de login > ativar **E-mail/senha**. Em Modelos, idioma português.
   - Firestore Database > Criar > local **southamerica-east1 (São Paulo)**, modo produção.
   - Storage > Começar > mesmo local.
   - Configurações do projeto > Seus apps > **App da Web** > copiar o objeto `firebaseConfig`.
2. **GitHub** (repositório privado), em Settings > Secrets and variables > Actions:
   - Secret `FIREBASE_WEB_CONFIG`: o `firebaseConfig` do passo 1 em JSON (com aspas nas chaves).
   - Secret `FIREBASE_SERVICE_ACCOUNT`: o JSON de uma conta de serviço (Configurações do projeto > Contas de serviço > Gerar nova chave privada). Colar direto no GitHub, não mandar por chat.
   - Secret `ARCGIS_KEY` (opcional): chave da ArcGIS Location Platform com acesso a Basemaps. Sem ela o satélite usa o servidor público da Esri.
   - Variable `FIREBASE_PROJECT_ID`: o ID do projeto.
   - A conta de serviço precisa dos papéis: Firebase Admin, Cloud Functions Admin, Service Account User, Secret Manager Viewer (ou rodar o primeiro deploy pelo computador com `firebase deploy`).
3. **Leitura de romaneio por IA** (a única IA do app desde 13/12/2026; nota fiscal e IA Agro foram retiradas): criar uma chave em console.anthropic.com e guardar no projeto com `firebase functions:secrets:set ANTHROPIC_API_KEY` (ou pelo Secret Manager do Google Cloud, nome `ANTHROPIC_API_KEY`). Até lá, o app avisa que a leitura não está ativa e os romaneios são lançados à mão.
   - Enquanto não houver chave, dá para publicar sem a função: variable `DEPLOY_ONLY` = `hosting,firestore,storage`.

## Cobrança da assinatura (Asaas)
Funções `cobranca-*` em `functions-cobranca/cobranca.js`. Toda conta nova ganha 7 dias de teste grátis sem cartão. O dono assina em **Fazenda > Assinatura** (mensal, anual, acessos extras). A oferta de fundador foi fechada em 16/12/2026 (`fundadorAberto: false`); quem já era fundador mantém o preço até o fim do prazo. O Asaas cobra por Pix, boleto ou cartão e avisa o app pelo webhook. Pago = fazendas liberadas até o próximo vencimento + 5 dias. Vencido = todas as fazendas desse dono ficam **somente leitura** (nada é apagado; excluir e liberar suporte continuam possíveis). A conta `agrosafrax@gmail.com` é cortesia (parâmetro `COBRANCA_ISENTOS`).

```
assinaturas/{uid}                 (só abre pelo código da conta; listar todas é bloqueado) status (teste|aguardando|ativa|atrasada|cancelada|estornada|cortesia), ate (ms), ciclo, extras, valor, fundador
assinaturas/{uid}/privado/asaas   customer, subscription  (só as funções)
config/cobranca                   (opcional) muda preços sem deploy: mensal, anual, extraMensal, extraAnual, fundador, fundadorAberto, fundadorVagas, fundadorMeses, acessosInclusos, testeDias, carenciaDias
```

Para ligar (uma vez):
1. Asaas > Integrações > **Chaves de API** > gerar chave. Colar no Google Cloud > Secret Manager como `ASAAS_API_KEY` (nunca no chat nem no código).
2. Inventar uma senha longa e guardar no Secret Manager como `ASAAS_WEBHOOK_TOKEN`.
3. Publicar as funções: variable `DEPLOY_ONLY` = `hosting,firestore,storage,functions:cobranca` (ou rodar o workflow com isso).
4. Asaas > Integrações > **Webhooks** > novo: URL `https://southamerica-east1-<projeto>.cloudfunctions.net/cobranca-webhook`, token = o mesmo do passo 2, envio sequencial, eventos de **Cobranças** e **Assinaturas**.
5. `public/config.js`: `cobranca: true`.

Para testar sem cobrar de verdade: conta em sandbox.asaas.com, chave do sandbox e parâmetro `ASAAS_AMBIENTE=sandbox` (arquivo `functions/.env`).

## Notas fiscais (NF-e) pela Notaas
Aba **Notas fiscais** (`#notas`, coleção `notas`). Funções `fiscal-*` em `functions-fiscal/` (codebase "fiscal"), que conversam com a [Notaas](https://notaas.com.br) (API `https://platform.notaas.com.br/api/v1`). A Notaas aceita produtor rural pessoa física (CPF + inscrição estadual). Uma conta da AgroSafraPro atende todas as fazendas: com a chave da organização, cada produtor vira um "projeto" lá, com o próprio certificado A1 e a própria chave (guardada em `fiscalChaves/{fid}`, só as funções leem).
- **Emitir nota de venda de grãos**: a partir de um contrato da Comercialização (comprador, grão, preço, vencimento). Peso em kg, preço por saca; NCM, CFOP e ICMS sugeridos pela operação (venda no estado CST 51 diferido 100%, outro estado, exportação, remessa para armazém) e editáveis; PIS/COFINS CST 08. Produtor pessoa física usa série 920 a 969 (padrão 920); o número da nota a Notaas controla. Autorizada, a nota pode registrar a entrega no contrato. Rejeitada: corrigir e reenviar. Cancelar em até 24 h. DANFE e XML para baixar.
- **Puxar notas**: a Notaas consulta a Distribuição DF-e da SEFAZ pelo CPF/CNPJ do produtor e dá ciência automática; o botão **Buscar notas na SEFAZ** traz o que chegou (`fiscal-buscar`, `GET /recebidas` com cursor). A nota recebida pode ser lançada no Financeiro (com as parcelas da duplicata) ou item a item no Estoque, e confirmada ou desconhecida na SEFAZ.
- **Importar XML** funciona sem o serviço fiscal (lido no aparelho).

```
fazendas/{fid}/fiscal/emitente   cpfCnpj, nome, ie, end{...}, ambiente (homologacao|producao), serie, certValidade, buscado  (só as funções gravam)
fazendas/{fid}/notas/{id}        tipo (saida|entrada), origem (emitida|sefaz|xml), status, numero, chave, valor, itens[], dups[], contratoId...
fiscalChaves/{fid}               projeto, chave (do projeto na Notaas), cursor  (sem regra: só as funções)
```

Para ligar (uma vez):
1. Criar a conta em notaas.com.br e gerar uma **chave de API da organização** (`ntaas_org_...`).
2. Google Cloud > Secret Manager: `NOTAAS_ORG_KEY` (nunca no chat nem no código).
3. Publicar: incluir `functions:fiscal` no deploy (`ONLY` do workflow ou variable `DEPLOY_ONLY`).
4. No app, aba Notas fiscais > **Dados do emitente** (CPF, inscrição estadual numérica, endereço da propriedade, série) e enviar o certificado A1 (.pfx). Começa em **homologação** (teste, sem valor fiscal); trocar para produção depois de conferir as notas com o contador.
Parâmetro opcional (`functions-fiscal/.env`): `FISCAL_API`.
Testes sem rede da montagem e leitura da NF-e: `node testes/fiscal.test.mjs`.

## Assistente no WhatsApp (relatórios e notas fiscais)
Funções `whatsapp-*` em `functions-whatsapp/` (codebase "whatsapp", fora do deploy padrão), pela **API oficial do WhatsApp (Meta Cloud API)** e a IA da Anthropic (Claude Opus 5.5, esforço baixo).
- A pessoa liga o próprio número em **Fazenda > Sua conta > WhatsApp** (`whatsapp-vincular` gera o código; ela manda `AGRO 123456` para o número do AgroSafraPro). Um número por conta; responde sobre a fazenda aberta na hora de ligar (dá para trocar pela conversa).
- Perguntas: resumo das safras, custos por categoria/talhão/mês, contas a pagar e receber e saldo, estoque, comercialização, colheita (romaneios), chuva, operações e notas. As contas são as mesmas do app (`relatorios.js`) e respeitam o acesso: funcionário só vê as abas dele, e sem Custos/Financeiro não vê R$.
- Nota fiscal: a IA só **prepara** (`nota.js` repete endereço, IE, CFOP, impostos e frete da última nota daquele cliente; cliente novo é pelo app). O resumo vai para a pessoa e **só a resposta "SIM" (a mensagem inteira) em até 15 minutos** grava `fiscalPedidos/{id}`; quem emite é `fiscal-pedidoWhatsapp` (codebase fiscal), que registra a entrega no contrato e manda o DANFE em PDF no WhatsApp.
- Limite: 300 mensagens por mês por dono de fazenda (`planos/{uid do dono}.waCota` muda). Assinatura vencida: só consulta. Áudio e foto ainda não.
- Liberado só para as contas de `WA_EMAILS` (hoje agrosafrax@gmail.com); `*` libera para todos os clientes.

```
whatsappNumeros/{fone}   uid, email, fid        whatsappConversas/{fone}   hist[], pendente{pedido,resumo,ate}
whatsappCodigos/{cod}    uid, fid, ate          whatsappUso/{dono}_{AAAA-MM}   n          whatsappTentativas/{fone}   n, desde
whatsappEntrada/{msgId}  mensagem recebida      whatsappSaida/{id}   para, texto, arquivo   fiscalPedidos/{id}   (todas sem regra: só as funções)
```

Para ligar (uma vez):
1. Um número de celular **só para o robô** (chip novo ou fixo), que não esteja no WhatsApp comum.
2. developers.facebook.com > Criar app > tipo **Empresa** > adicionar o produto **WhatsApp**; ligar à conta Meta Business do AgroSafraPro, cadastrar e verificar o número, e pôr um cartão em Meta Business > Cobrança (sem cartão a Meta não entrega).
3. Meta Business > Usuários do sistema: criar um usuário admin, dar acesso ao app e à conta do WhatsApp e gerar um **token permanente** com `whatsapp_business_messaging` e `whatsapp_business_management`.
4. Secret Manager: `WA_TOKEN` (o token), `WA_APP_SECRET` (Configurações do app > Básico > Chave secreta), `WA_VERIFY_TOKEN` (uma senha inventada) e `ANTHROPIC_API_KEY` (a mesma da leitura de romaneio).
5. `functions-whatsapp/.env`: `WA_PHONE_ID` (WhatsApp > Configuração da API > Identificação do número) e `WA_NUMERO` (o número com 55 e DDD, só dígitos).
6. Publicar `functions:whatsapp` (e `functions:fiscal` para as notas). Na Meta, WhatsApp > Configuração > Webhook: URL `https://southamerica-east1-agrosafra-9125a.cloudfunctions.net/whatsapp-webhook`, token = `WA_VERIFY_TOKEN`, assinar o campo **messages**.
Custo: a Meta cobra cada mensagem enviada (no Brasil, perto de US$ 0,007 cada, desde out/2026) e a IA uns centavos por pergunta.
Testes sem rede (Firestore e IA simulados): `node testes/whatsapp.test.mjs`.

## Marketing (captação de clientes)
Funções `marketing-*` em `functions-cobranca/marketing.js` (publicadas junto com a cobrança).
- O formulário do site (`site/index.html`) manda o pedido para `marketing-contato`, que grava em `contatos/{id}` com a origem da visita (`?origem=`, `?utm_source=`, `?ref=` ou o site de onde a pessoa veio). Se a função falhar, o site abre o e-mail como antes.
- `marketing-vagas` diz quantas vagas de fundador restam (0 com a oferta fechada); o site não mostra mais.
- No app, a conta da empresa (`COBRANCA_ISENTOS`, hoje agrosafrax@gmail.com) vê o menu **Marketing**: contatos com etapa (Novo, Conversando, Em teste, Assinante, Perdido), anotações e botão de WhatsApp com mensagem pronta; e as contas do app com situação do teste, fazendas e talhões cadastrados (parado = em teste há mais de 2 dias sem talhão).
- `contatos` não tem regra no Firestore: só as funções leem e gravam.
- Links para divulgar com origem: `https://www.agrosafrapro.com.br/?origem=instagram`, `?origem=whatsapp`, `?origem=google`, `?origem=evento&cupom=nome-do-evento`.

## Avisos no celular do dono
Funções `avisos-*` em `functions-cobranca/avisos.js` (publicadas junto com a cobrança), pelo Firebase Cloud Messaging.
- A conta da empresa (`COBRANCA_ISENTOS`) liga em **Marketing > Avisos no celular**, em cada aparelho onde quer receber. O token fica em `avisosAparelhos/{hash}` (sem regra: só as funções).
- Avisa quando: alguém cria conta (teste grátis começa), cadastra fazenda, pede teste pelo site, ou abre o app instalado pela primeira vez num aparelho (`avisos-instalou`, um aviso por conta e tipo de aparelho, registro em `avisosInstalou/{uid}`).
- A mensagem vai só com `data` (titulo, corpo, url, tag) e quem mostra a notificação é o `public/sw.js`. Tocar na notificação abre o app em Marketing.
- iPhone: só recebe com o app instalado na tela inicial e aberto pelo ícone (iOS 16.4 ou mais novo). Android e computador: Chrome ou Edge.

## Primeiro acesso
Abrir o endereço `https://<projeto>.web.app`, criar a conta, confirmar o e-mail e cadastrar a fazenda. Quem cria a fazenda é o dono (administrador fixo). Em **Fazenda > Equipe** o administrador convida pessoas por e-mail, escolhe o papel e as abas; a pessoa cria a conta com aquele e-mail e entra direto.

## Testes
Com o emulador do Firebase (precisa de Java): `npm i firebase-tools @firebase/rules-unit-testing firebase` e depois
`firebase emulators:exec --project demo-lavoura --only firestore,storage "node testes/regras.test.mjs"` (casos de permissão).
`firebase emulators:exec --project demo-vazamento --only firestore,storage "node testes/vazamento.test.mjs"` (uma conta ou fazenda tentando ver ou mexer nos dados de outra, listar assinaturas, ler marketing e arquivos).
`testes/ia.test.cjs`: limite mensal da leitura de romaneio por dono (somando todas as fazendas; padrão 80 leituras, muda em planos/{uid do dono}.leituraCota) e bloqueio com acesso vencido. Como rodar está no topo do arquivo.
`testes/telas.test.cjs` percorre o app num navegador contra os emuladores (cadastro, convite, funcionário com abas limitadas, fotos).
Para apontar o app para os emuladores, coloque `emulador: true` no config.js.

## Site de vendas e domínio
- O site de apresentação fica em `site/` e é publicado no site `agrosafrapro` do mesmo projeto Firebase (o app continua no site padrão `agrosafra-9125a`). O mesmo workflow publica os dois.
- Domínio: agrosafrapro.com.br (Registro.br). `www.agrosafrapro.com.br` aponta para o site de vendas e `app.agrosafrapro.com.br` para o app (domínios personalizados no console do Firebase Hosting).
