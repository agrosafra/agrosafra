// Configuração pública do app (não é segredo: o Firebase protege os dados pelas regras de segurança).
// Projeto Firebase: agrosafra-9125a (Console > Configurações do projeto > Seus apps > AgroSafra).
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyDzzzBwNYB66CO7Xl22LyvLFLdOr4eXQT8",
  authDomain: "agrosafra-9125a.firebaseapp.com",
  projectId: "agrosafra-9125a",
  storageBucket: "agrosafra-9125a.firebasestorage.app",
  messagingSenderId: "403218777196",
  appId: "1:403218777196:web:b42c708b7646c804cf0449",
  regiao: "southamerica-east1",   // onde roda a função de leitura de romaneio/nota
  iaRomaneio: true,               // leitura de romaneio por IA (função lerDocumento; chave ANTHROPIC_API_KEY no Secret Manager)
  cobranca: true,                 // assinatura pelo Asaas (funções cobranca-*); false esconde a tela de assinatura
  arcgisKey: ""                   // chave da ArcGIS Location Platform para o satélite (opcional)
};
