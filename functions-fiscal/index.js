// Notas fiscais (NF-e) pela ACBr API (codebase "fiscal", publicado com --only functions:fiscal).
// Funções: fiscal-status, fiscal-configurar, fiscal-certificado, fiscal-emitir, fiscal-atualizar, fiscal-cancelar,
// fiscal-arquivo, fiscal-buscar, fiscal-manifestar, fiscal-pedidoChat (nota pedida pelo assistente no Telegram). Detalhes em fiscal.js; montagem e leitura da NF-e em nfe.js.
import { initializeApp } from "firebase-admin/app";
initializeApp();
import * as f from "./fiscal.js";
export const fiscal = {
  status: f.status, configurar: f.configurar, certificado: f.certificado, emitir: f.emitir, atualizar: f.atualizar,
  cancelar: f.cancelar, arquivo: f.arquivo, buscar: f.buscar, manifestar: f.manifestar, pedidoChat: f.pedidoChat,
};
