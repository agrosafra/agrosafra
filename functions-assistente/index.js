// Assistente do AgroSafraPro no Telegram (codebase "assistente", publicado com --only functions:assistente).
// Funções assistente-telegram, -processar, -enviar, -status, -vincular, -desvincular, -ativar: detalhes em funcoes.js;
// a conversa com a IA e as ferramentas em agente.js; as contas dos relatórios em relatorios.js; a nota em nota.js;
// o canal do Telegram em telegram.js e o do WhatsApp (pronto, ainda não publicado) em wa.js.
import * as f from "./funcoes.js";
export const assistente = { telegram: f.telegram, processar: f.processar, enviar: f.enviar, status: f.status, vincular: f.vincular, desvincular: f.desvincular, ativar: f.ativar };
