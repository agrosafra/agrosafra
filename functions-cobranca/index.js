// Cobrança da assinatura do AgroSafraPro pelo Asaas (codebase "cobranca", publicado com --only functions:cobranca).
// Funções: cobranca-minha, cobranca-assinar, cobranca-alterarExtras, cobranca-fatura, cobranca-cancelar,
// cobranca-fazendaNova, cobranca-webhook, cobranca-verConta. Detalhes em cobranca.js.
// Marketing: marketing-contato, marketing-vagas, marketing-painel, marketing-salvar. Detalhes em marketing.js.
import { initializeApp } from "firebase-admin/app";
initializeApp();
import * as cob from "./cobranca.js";
import * as mkt from "./marketing.js";
export const cobranca = {
  minha: cob.minha, assinar: cob.assinar, alterarExtras: cob.alterarExtras, fatura: cob.fatura,
  cancelar: cob.cancelar, fazendaNova: cob.fazendaNova, webhook: cob.webhook, verConta: cob.verConta,
};
export const marketing = { contato: mkt.contato, vagas: mkt.vagas, painel: mkt.painel, salvar: mkt.salvar };
