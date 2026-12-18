// Assistente do AgroSafraPro no WhatsApp (codebase "whatsapp", publicado com --only functions:whatsapp).
// Funções whatsapp-webhook, -processar, -enviar, -status, -vincular, -desvincular: detalhes em funcoes.js;
// a conversa com a IA e as ferramentas em agente.js; as contas dos relatórios em relatorios.js; a nota em nota.js.
import * as f from "./funcoes.js";
export const whatsapp = { webhook: f.webhook, processar: f.processar, enviar: f.enviar, status: f.status, vincular: f.vincular, desvincular: f.desvincular };
