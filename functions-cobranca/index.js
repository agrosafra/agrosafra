// Cobrança da assinatura do AgroSafraPro pelo Asaas (codebase "cobranca", publicado com --only functions:cobranca).
// Funções: cobranca-minha, cobranca-assinar, cobranca-alterarExtras, cobranca-fatura, cobranca-cancelar,
// cobranca-fazendaNova, cobranca-webhook, cobranca-verConta. Detalhes em cobranca.js.
import { initializeApp } from "firebase-admin/app";
initializeApp();
import * as cob from "./cobranca.js";
export const cobranca = {
  minha: cob.minha, assinar: cob.assinar, alterarExtras: cob.alterarExtras, fatura: cob.fatura,
  cancelar: cob.cancelar, fazendaNova: cob.fazendaNova, webhook: cob.webhook, verConta: cob.verConta,
};
