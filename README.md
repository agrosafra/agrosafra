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
3. **Leitura de romaneio e nota fiscal por IA**: criar uma chave em console.anthropic.com e guardar no projeto com `firebase functions:secrets:set ANTHROPIC_API_KEY` (ou pelo Secret Manager do Google Cloud, nome `ANTHROPIC_API_KEY`). Até lá, o app avisa que a leitura não está ativa e os romaneios são lançados à mão.
   - Enquanto não houver chave, dá para publicar sem a função: variable `DEPLOY_ONLY` = `hosting,firestore,storage`.

## Primeiro acesso
Abrir o endereço `https://<projeto>.web.app`, criar a conta, confirmar o e-mail e cadastrar a fazenda. Quem cria a fazenda é o dono (administrador fixo). Em **Fazenda > Equipe** o administrador convida pessoas por e-mail, escolhe o papel e as abas; a pessoa cria a conta com aquele e-mail e entra direto.

## Testes
Com o emulador do Firebase (precisa de Java): `npm i firebase-tools @firebase/rules-unit-testing firebase` e depois
`firebase emulators:exec --project demo-lavoura --only firestore,storage "node testes/regras.test.mjs"` (casos de permissão).
`testes/telas.test.cjs` percorre o app num navegador contra os emuladores (cadastro, convite, funcionário com abas limitadas, fotos).
Para apontar o app para os emuladores, coloque `emulador: true` no config.js.

## Site de vendas e domínio
- O site de apresentação fica em `site/` e é publicado no site `agrosafrapro` do mesmo projeto Firebase (o app continua no site padrão `agrosafra-9125a`). O mesmo workflow publica os dois.
- Domínio: agrosafrapro.com.br (Registro.br). `www.agrosafrapro.com.br` aponta para o site de vendas e `app.agrosafrapro.com.br` para o app (domínios personalizados no console do Firebase Hosting).
