// Cobrança da assinatura do AgroSafraPro pelo Asaas (codebase "cobranca", publicado com --only functions:cobranca).
// Funções: cobranca-minha, cobranca-assinar, cobranca-alterarExtras, cobranca-fatura, cobranca-cancelar,
// cobranca-contaNova, cobranca-webhook, cobranca-verConta. Detalhes em cobranca.js.
import { initializeApp } from "firebase-admin/app";
initializeApp();
import * as cob from "./cobranca.js";
export const cobranca = {
  minha: cob.minha, assinar: cob.assinar, alterarExtras: cob.alterarExtras, fatura: cob.fatura,
  cancelar: cob.cancelar, contaNova: cob.contaNova, webhook: cob.webhook, verConta: cob.verConta,
};
