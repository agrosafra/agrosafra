// Testes da montagem e da leitura da NF-e (sem rede): node testes/fiscal.test.mjs
import assert from "node:assert/strict";
import { montarNFe, montarNotaas, lerXmlNFe, dhSefaz } from "../functions-fiscal/nfe.js";

const em = { cpfCnpj: "123.456.789-09", nome: "Produtor Teste", ie: "13.123.456-7", end: { xLgr: "Estrada X", nro: "km 10", xBairro: "Zona Rural", cMun: "5106240", xMun: "Nova Ubiratã", UF: "MT", CEP: "78888-000" } };
const ped = (o = {}) => ({
  natOp: "Venda de produção do estabelecimento",
  dest: { doc: "11.222.333/0001-81", nome: "Trading Exemplo", ie: "131234567", indIEDest: 1, end: { xLgr: "Rua A", nro: "1", xBairro: "Centro", cMun: "5107925", xMun: "Sorriso", UF: "MT", CEP: "78890000" } },
  item: { grao: "Soja", kg: 37000, precoSaca: 123.7, cfop: "5101", cst: "51" },
  frete: { mod: 1, placa: "qba-1c23", ufPlaca: "MT" },
  pagamento: { venc: "2099-02-10" }, infCpl: "ICMS diferido.", ...o,
});
let ok = 0;
const t = (nome, f) => { f(); ok++; console.log("ok -", nome); };
const AG = Date.UTC(2026, 11, 10, 15, 0, 0);

t("venda dentro de MT com ICMS diferido", () => {
  const { infNFe: n, ambiente } = montarNFe(em, ped(), { numero: 12, serie: 1, ambiente: "homologacao", referencia: "r1", agora: AG });
  assert.equal(ambiente, "homologacao");
  assert.equal(n.ide.cUF, 51); assert.equal(n.ide.idDest, 1); assert.equal(n.ide.nNF, 12); assert.equal(n.ide.indFinal, 0);
  assert.equal(n.ide.dhEmi, "2026-12-10T11:00:00-04:00");
  assert.equal(n.emit.CPF, "12345678909"); assert.equal(n.emit.IE, "131234567"); assert.equal(n.emit.CRT, 3);
  assert.equal(n.dest.CNPJ, "11222333000181"); assert.equal(n.dest.IE, "131234567");
  const p = n.det[0].prod;
  assert.equal(p.NCM, "12019000"); assert.equal(p.CFOP, "5101"); assert.equal(p.qCom, 37000); assert.equal(p.uCom, "KG");
  assert.equal(p.vProd, 76281.67); // 37000/60*123,70
  assert.deepEqual(n.det[0].imposto.ICMS, { ICMS51: { orig: 0, CST: "51" } });
  assert.equal(n.total.ICMSTot.vNF, 76281.67); assert.equal(n.total.ICMSTot.vICMS, 0);
  assert.equal(n.transp.modFrete, 1); assert.equal(n.transp.veicTransp.placa, "QBA1C23");
  assert.equal(n.cobr.dup[0].dVenc, "2099-02-10"); assert.equal(n.pag.detPag[0].indPag, 1);
  assert.equal(n.infAdic.infCpl, "ICMS diferido.");
});
t("venda para outro estado exige CFOP 6 e calcula ICMS 00", () => {
  const p = ped({ item: { grao: "Milho", kg: 6000, precoSaca: 60, cfop: "5101", cst: "00", pICMS: 12 } });
  p.dest.end.UF = "GO"; p.dest.end.cMun = "5208707";
  assert.throws(() => montarNFe(em, p, { numero: 1, serie: 1, ambiente: "homologacao", agora: AG }), /CFOP começa com 6/);
  p.item.cfop = "6101";
  const { infNFe: n } = montarNFe(em, p, { numero: 1, serie: 1, ambiente: "homologacao", agora: AG });
  assert.equal(n.ide.idDest, 2); assert.equal(n.det[0].prod.vProd, 6000);
  assert.equal(n.det[0].imposto.ICMS.ICMS00.vICMS, 720); assert.equal(n.total.ICMSTot.vICMS, 720);
  assert.equal(n.transp.veicTransp, undefined);
});
t("remessa para armazém sai sem pagamento", () => {
  const { infNFe: n } = montarNFe(em, ped({ item: { grao: "Soja", kg: 1000, precoSaca: 120, cfop: "5905", cst: "41" } }), { numero: 2, serie: 1, ambiente: "producao", agora: AG });
  assert.deepEqual(n.pag.detPag[0], { tPag: "90", vPag: 0 }); assert.equal(n.cobr, undefined);
  assert.deepEqual(n.det[0].imposto.ICMS, { ICMS40: { orig: 0, CST: "41" } });
});
t("comprador pessoa física sem IE vira consumidor final", () => {
  const p = ped(); p.dest = { ...p.dest, doc: "529.982.247-25", ie: "", indIEDest: 9 };
  const { infNFe: n } = montarNFe(em, p, { numero: 3, serie: 1, ambiente: "homologacao", agora: AG });
  assert.equal(n.dest.CPF, "52998224725"); assert.equal(n.dest.indIEDest, 9); assert.equal(n.dest.IE, undefined); assert.equal(n.ide.indFinal, 1);
});
t("erros de preenchimento", () => {
  assert.throws(() => montarNFe(em, ped({ item: { grao: "Soja", kg: 0, precoSaca: 100, cfop: "5101" } }), { numero: 1, agora: AG }), /kg/);
  const p = ped(); p.dest.end.cMun = ""; assert.throws(() => montarNFe(em, p, { numero: 1, agora: AG }), /IBGE/);
  assert.throws(() => montarNFe({ ...em, ie: "" }, ped(), { numero: 1, agora: AG }), /inscrição estadual/);
});
t("fuso de Cuiabá e de Brasília", () => {
  assert.equal(dhSefaz(AG, "MT"), "2026-12-10T11:00:00-04:00");
  assert.equal(dhSefaz(AG, "SP"), "2026-12-10T12:00:00-03:00");
});
t("lê XML de NF-e autorizada (compra de insumos)", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe51261211222333000181550010000045121000045127" versao="4.00"><ide><cUF>51</cUF><natOp>VENDA</natOp><mod>55</mod><serie>1</serie><nNF>4512</nNF><dhEmi>2026-11-03T10:00:00-04:00</dhEmi><tpNF>1</tpNF><tpAmb>1</tpAmb></ide><emit><CNPJ>11222333000181</CNPJ><xNome>Agropecuária Exemplo</xNome><enderEmit><xMun>Sorriso</xMun><UF>MT</UF></enderEmit><IE>131234567</IE></emit><dest><CPF>12345678909</CPF><xNome>Produtor Teste</xNome></dest><det nItem="1"><prod><cProd>A1</cProd><xProd>HERBICIDA X 20L</xProd><NCM>38089329</NCM><CFOP>5102</CFOP><uCom>L</uCom><qCom>200.0000</qCom><vUnCom>45.50</vUnCom><vProd>9100.00</vProd></prod></det><det nItem="2"><prod><cProd>B2</cProd><xProd>ÓLEO MINERAL</xProd><NCM>27101932</NCM><CFOP>5102</CFOP><uCom>L</uCom><qCom>50</qCom><vUnCom>20</vUnCom><vProd>1000.00</vProd></prod></det><total><ICMSTot><vNF>10100.00</vNF></ICMSTot></total><cobr><dup><nDup>001</nDup><dVenc>2026-12-03</dVenc><vDup>5050.00</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-03</dVenc><vDup>5050.00</vDup></dup></cobr><infAdic><infCpl>Pedido 77</infCpl></infAdic></infNFe></NFe><protNFe versao="4.00"><infProt><chNFe>51261211222333000181550010000045121000045127</chNFe><nProt>151260000012345</nProt><cStat>100</cStat></infProt></protNFe></nfeProc>`;
  const n = lerXmlNFe(xml);
  assert.equal(n.chave, "51261211222333000181550010000045121000045127"); assert.equal(n.numero, "4512"); assert.equal(n.data, "2026-11-03");
  assert.equal(n.emit.doc, "11222333000181"); assert.equal(n.dest.doc, "12345678909"); assert.equal(n.valor, 10100);
  assert.equal(n.itens.length, 2); assert.equal(n.itens[0].qtd, 200); assert.equal(n.itens[1].descricao, "ÓLEO MINERAL");
  assert.equal(n.dups.length, 2); assert.equal(n.dups[1].venc, "2027-01-03"); assert.equal(n.autorizada, true); assert.equal(n.ambiente, "producao");
  assert.throws(() => lerXmlNFe("<html></html>"), /não é o XML/);
});
t("pedido da Notaas: produtor CPF série 920, ICMS diferido 100%, PIS/COFINS 08", () => {
  const { corpo: c, resumo } = montarNotaas(em, ped(), { agora: AG });
  assert.equal(c.serie, 920); assert.equal(resumo.serie, 920); assert.equal(c.modelo, 55);
  assert.equal(c.dataEmissao, "2026-12-10T11:00:00-04:00"); assert.equal(c.destinoOperacao, 1);
  assert.equal(c.dest.cnpj, "11222333000181"); assert.equal(c.dest.ie, "131234567"); assert.equal(c.dest.indicadorIE, 1);
  assert.equal(c.dest.endereco.codigoMunicipio, 5107925); assert.equal(c.dest.endereco.uf, "MT");
  const i = c.items[0];
  assert.equal(i.ncm, "12019000"); assert.equal(i.cfop, "5101"); assert.equal(i.quantidade, 37000); assert.equal(i.valorTotal, 76281.67);
  assert.equal(i.cst, "51"); assert.equal(i.percentualDiferimento, 100); assert.equal(i.aliquotaIcms, undefined);
  assert.equal(i.cstPis, "08"); assert.equal(i.cstCofins, "08");
  assert.equal(c.transporte.modalidadeFrete, 1); assert.equal(c.transporte.veiculo.placa, "QBA1C23"); assert.equal(c.transporte.volumes[0].especie, "GRANEL");
  assert.equal(c.cobranca.parcelas[0].vencimento, "2099-02-10"); assert.equal(c.pagamentos[0].valor, 76281.67);
  assert.equal(c.infCpl, "ICMS diferido.");
  assert.equal(montarNotaas(em, ped(), { serie: 921, agora: AG }).corpo.serie, 921);
  assert.equal(montarNotaas({ ...em, cpfCnpj: "11222333000181" }, ped(), { agora: AG }).corpo.serie, 1);
});
t("pedido da Notaas: outro estado com ICMS 12%", () => {
  const p = ped({ item: { grao: "Milho", kg: 6000, precoSaca: 60, cfop: "6101", cst: "00", pICMS: 12 } });
  p.dest.end.UF = "GO"; p.dest.end.cMun = "5208707";
  const { corpo: c } = montarNotaas(em, p, { agora: AG });
  assert.equal(c.destinoOperacao, 2); assert.equal(c.items[0].aliquotaIcms, 12); assert.equal(c.transporte.veiculo, undefined);
});
console.log(`${ok} testes ok`);
