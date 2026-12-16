// Cobrança da assinatura do AgroSafraPro pelo Asaas (codebase "cobranca", publicado com --only functions:cobranca).
// Funções: cobranca-minha, cobranca-assinar, cobranca-alterarExtras, cobranca-fatura, cobranca-cancelar,
// cobranca-fazendaNova, cobranca-webhook, cobranca-verConta. Detalhes em cobranca.js.
// Avisos no celular do dono: avisos-ligar, avisos-desligar, avisos-testar, avisos-instalou, avisos-aplicacao (aplicação realizada). Detalhes em avisos.js.
// Sugestões dos clientes: sugestoes (uma função só, com data.acao). Detalhes em sugestoes.js.
// Marketing: marketing-contato, marketing-vagas, marketing-painel, marketing-salvar, marketing-visita. Detalhes em marketing.js.
import { initializeApp } from "firebase-admin/app";
initializeApp();
import * as cob from "./cobranca.js";
import * as mkt from "./marketing.js";
import * as avi from "./avisos.js";
export { sugestoes } from "./sugestoes.js";
export const cobranca = {
  minha: cob.minha, assinar: cob.assinar, alterarExtras: cob.alterarExtras, fatura: cob.fatura,
  cancelar: cob.cancelar, fazendaNova: cob.fazendaNova, webhook: cob.webhook, verConta: cob.verConta,
};
export const marketing = { contato: mkt.contato, vagas: mkt.vagas, painel: mkt.painel, salvar: mkt.salvar, visita: mkt.visita };
export const avisos = { ligar: avi.ligar, desligar: avi.desligar, testar: avi.testar, instalou: avi.instalou, aplicacao: avi.aplicacao };
