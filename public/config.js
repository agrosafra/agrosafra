// Configuração pública do app (não é segredo: o Firebase protege os dados pelas regras de segurança).
// Copie os valores de: Console do Firebase > Configurações do projeto > Seus apps > App da Web.
window.FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
  regiao: "southamerica-east1",   // onde roda a função de leitura de romaneio
  iaRomaneio: true,               // false desliga a leitura de romaneio por IA
  arcgisKey: ""                   // chave da ArcGIS Location Platform para o satélite (opcional, recomendada)
};
