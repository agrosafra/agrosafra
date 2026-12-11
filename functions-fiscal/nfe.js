// Montagem da NF-e de venda de grãos (layout da SEFAZ e pedido da Notaas) e leitura do XML de notas.
// Sem acesso à rede: tudo aqui é testável com `node testes/fiscal.test.mjs`.
import { XMLParser } from "fast-xml-parser";

export const UF_COD = {
  RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29,
  MG: 31, ES: 32, RJ: 33, SP: 35, PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53,
};
// Fuso de cada UF (sem horário de verão desde 2019)
const FUSO = { AC: "-05:00", AM: "-04:00", RR: "-04:00", RO: "-04:00", MT: "-04:00", MS: "-04:00" };
export const fusoUF = (uf) => FUSO[uf] || "-03:00";

// Grãos: NCM e código interno do produto
export const GRAOS = {
  Soja: { ncm: "12019000", desc: "SOJA EM GRAOS" },
  Milho: { ncm: "10059010", desc: "MILHO EM GRAOS" },
  "Algodão": { ncm: "52010020", desc: "ALGODAO EM PLUMA" },
  "Feijão": { ncm: "07133399", desc: "FEIJAO EM GRAOS" },
  Gergelim: { ncm: "12074090", desc: "GERGELIM EM GRAOS" },
  Sorgo: { ncm: "10079000", desc: "SORGO EM GRAOS" },
  Trigo: { ncm: "10019900", desc: "TRIGO EM GRAOS" },
};

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const so = (s) => String(s || "").replace(/\D/g, "");
const txt = (s, max) => String(s || "").normalize("NFC").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, max || 500);

// Data e hora no formato da SEFAZ (AAAA-MM-DDThh:mm:ss-04:00) no fuso da UF do emitente
export function dhSefaz(ms, uf) {
  const f = fusoUF(uf);
  const off = (f[0] === "-" ? -1 : 1) * (Number(f.slice(1, 3)) * 60 + Number(f.slice(4, 6)));
  return new Date(ms + off * 60000).toISOString().slice(0, 19) + f;
}

function icms(cst, vProd, it) {
  const orig = 0;
  const c = String(cst || "51");
  if (c === "00") {
    const p = Number(it.pICMS) || 0;
    return { v: r2(vProd * p / 100), bc: vProd, g: { ICMS00: { orig, CST: "00", modBC: 3, vBC: vProd, pICMS: p, vICMS: r2(vProd * p / 100) } } };
  }
  if (c === "20") {
    const p = Number(it.pICMS) || 0, red = Number(it.pRedBC) || 0, bc = r2(vProd * (1 - red / 100));
    return { v: r2(bc * p / 100), bc, g: { ICMS20: { orig, CST: "20", modBC: 3, pRedBC: red, vBC: bc, pICMS: p, vICMS: r2(bc * p / 100) } } };
  }
  if (c === "40" || c === "41" || c === "50") return { v: 0, bc: 0, g: { ICMS40: { orig, CST: c } } };
  if (c === "90") return { v: 0, bc: 0, g: { ICMS90: { orig, CST: "90" } } };
  // 51: diferimento (padrão na venda de grãos dentro de MT)
  return { v: 0, bc: 0, g: { ICMS51: { orig, CST: "51" } } };
}

// Monta o pedido de emissão da ACBr API.
// em = dados do emitente (fazenda.fiscal): { cpfCnpj, nome, ie, fone, email, end: { xLgr, nro, xCpl, xBairro, cMun, xMun, UF, CEP } }
// p  = pedido vindo do app (ver fiscal.js > emitir)
export function montarNFe(em, p, { numero, serie, ambiente, referencia, agora = Date.now() }) {
  const ufE = em.end.UF, dest = p.dest || {}, de = dest.end || {}, it = p.item || {}, fr = p.frete || {}, pg = p.pagamento || {};
  const exterior = de.UF === "EX";
  const idDest = exterior ? 3 : (de.UF && de.UF !== ufE ? 2 : 1);
  const kg = Number(it.kg) || 0, precoSc = Number(it.precoSaca) || 0;
  if (kg <= 0) throw new Error("Informe a quantidade em kg.");
  if (precoSc <= 0) throw new Error("Informe o preço por saca.");
  const vUn = Math.round(precoSc / 60 * 1e10) / 1e10;
  const vProd = r2(kg * precoSc / 60);
  const g = GRAOS[it.grao] || {};
  const ncm = so(it.ncm) || g.ncm;
  if (!ncm || ncm.length !== 8) throw new Error("NCM do produto inválido.");
  const cfop = so(it.cfop);
  if (!/^[1-7]\d{3}$/.test(cfop)) throw new Error("CFOP inválido.");
  if (idDest === 1 && cfop[0] !== "5") throw new Error("Comprador no mesmo estado: o CFOP começa com 5.");
  if (idDest === 2 && cfop[0] !== "6") throw new Error("Comprador de outro estado: o CFOP começa com 6.");
  if (idDest === 3 && cfop[0] !== "7") throw new Error("Comprador no exterior: o CFOP começa com 7.");
  const ic = icms(it.cst, vProd, it);
  const docD = so(dest.doc);
  const indIEDest = Number(dest.indIEDest) || (so(dest.ie) ? 1 : 9);
  const destino = {
    ...(exterior ? { idEstrangeiro: txt(dest.doc, 20) } : docD.length === 14 ? { CNPJ: docD } : { CPF: docD }),
    xNome: txt(dest.nome, 60),
    enderDest: exterior
      ? { xLgr: txt(de.xLgr, 60) || "EXTERIOR", nro: txt(de.nro, 60) || "SN", xBairro: txt(de.xBairro, 60) || "EXTERIOR", cMun: "9999999", xMun: "EXTERIOR", UF: "EX", cPais: String(de.cPais || "1058"), xPais: txt(de.xPais, 60) }
      : { xLgr: txt(de.xLgr, 60), nro: txt(de.nro, 60) || "SN", ...(de.xCpl ? { xCpl: txt(de.xCpl, 60) } : {}), xBairro: txt(de.xBairro, 60) || "ZONA RURAL", cMun: so(de.cMun), xMun: txt(de.xMun, 60), UF: de.UF, CEP: so(de.CEP) || undefined, cPais: "1058", xPais: "BRASIL" },
    indIEDest,
    ...(indIEDest === 1 ? { IE: so(dest.ie) } : {}),
    ...(dest.email ? { email: txt(dest.email, 60) } : {}),
  };
  if (!exterior && (!destino.enderDest.cMun || destino.enderDest.cMun.length !== 7)) throw new Error("Código IBGE do município do comprador inválido (7 dígitos). Preencha o CEP.");
  if (!exterior && ![11, 14].includes(docD.length)) throw new Error("CPF ou CNPJ do comprador inválido.");
  const semPag = cfop.endsWith("905") || cfop.endsWith("501") || cfop.endsWith("949") || pg.semPagamento;
  const aPrazo = !semPag && pg.venc && pg.venc > dhSefaz(agora, ufE).slice(0, 10);
  const docE = so(em.cpfCnpj);
  const infNFe = {
    versao: "4.00",
    ide: {
      cUF: UF_COD[ufE], natOp: txt(p.natOp || "VENDA DE PRODUCAO DO ESTABELECIMENTO", 60), mod: 55, serie: Number(serie) || 1, nNF: Number(numero),
      dhEmi: dhSefaz(agora, ufE), dhSaiEnt: dhSefaz(agora, ufE), tpNF: 1, idDest, cMunFG: so(em.end.cMun), tpImp: 1, tpEmis: 1,
      finNFe: 1, indFinal: indIEDest === 9 ? 1 : 0, indPres: 9, indIntermed: 0, procEmi: 0, verProc: "AgroSafraPro 1.0",
    },
    emit: {
      ...(docE.length === 14 ? { CNPJ: docE } : { CPF: docE }),
      xNome: txt(em.nome, 60),
      enderEmit: { xLgr: txt(em.end.xLgr, 60), nro: txt(em.end.nro, 60) || "SN", ...(em.end.xCpl ? { xCpl: txt(em.end.xCpl, 60) } : {}), xBairro: txt(em.end.xBairro, 60) || "ZONA RURAL", cMun: so(em.end.cMun), xMun: txt(em.end.xMun, 60), UF: ufE, CEP: so(em.end.CEP), cPais: "1058", xPais: "BRASIL", ...(so(em.fone) ? { fone: so(em.fone) } : {}) },
      IE: so(em.ie),
      CRT: 3,
    },
    dest: destino,
    det: [{
      nItem: 1,
      prod: {
        cProd: txt(it.codigo || ncm, 60), cEAN: "SEM GTIN", xProd: txt(it.descricao || g.desc || it.grao, 120), NCM: ncm, CFOP: cfop,
        uCom: "KG", qCom: kg, vUnCom: vUn, vProd, cEANTrib: "SEM GTIN", uTrib: "KG", qTrib: kg, vUnTrib: vUn, indTot: 1,
        ...(p.pedido ? { xPed: txt(p.pedido, 15) } : {}),
      },
      imposto: { ICMS: ic.g, PIS: { PISNT: { CST: "08" } }, COFINS: { COFINSNT: { CST: "08" } } },
      ...(it.infAdProd ? { infAdProd: txt(it.infAdProd, 500) } : {}),
    }],
    total: {
      ICMSTot: {
        vBC: ic.bc, vICMS: ic.v, vICMSDeson: 0, vFCP: 0, vBCST: 0, vST: 0, vFCPST: 0, vFCPSTRet: 0, vProd, vFrete: 0, vSeg: 0, vDesc: 0,
        vII: 0, vIPI: 0, vIPIDevol: 0, vPIS: 0, vCOFINS: 0, vOutro: 0, vNF: vProd,
      },
    },
    transp: {
      modFrete: [0, 1, 2, 3, 4, 9].includes(Number(fr.mod)) ? Number(fr.mod) : 9,
      ...(fr.transp && (so(fr.transp.doc) || fr.transp.nome) ? { transporta: {
        ...(so(fr.transp.doc).length === 14 ? { CNPJ: so(fr.transp.doc) } : so(fr.transp.doc) ? { CPF: so(fr.transp.doc) } : {}),
        ...(fr.transp.nome ? { xNome: txt(fr.transp.nome, 60) } : {}), ...(so(fr.transp.ie) ? { IE: so(fr.transp.ie) } : {}),
        ...(fr.transp.ender ? { xEnder: txt(fr.transp.ender, 60) } : {}), ...(fr.transp.mun ? { xMun: txt(fr.transp.mun, 60) } : {}), ...(fr.transp.uf ? { UF: fr.transp.uf } : {}),
      } } : {}),
      ...(idDest === 1 && fr.placa ? { veicTransp: { placa: String(fr.placa).toUpperCase().replace(/[^A-Z0-9]/g, ""), ...(fr.ufPlaca ? { UF: fr.ufPlaca } : {}) } } : {}),
      vol: [{ qVol: 1, esp: "GRANEL", pesoL: kg, pesoB: Number(fr.pesoBruto) || kg }],
    },
    ...(aPrazo ? { cobr: { fat: { nFat: String(numero), vOrig: vProd, vDesc: 0, vLiq: vProd }, dup: [{ nDup: "001", dVenc: pg.venc, vDup: vProd }] } } : {}),
    pag: { detPag: [semPag ? { tPag: "90", vPag: 0 } : { indPag: aPrazo ? 1 : 0, tPag: pg.tPag || "18", ...(pg.tPag === "99" ? { xPag: "Outros" } : {}), vPag: vProd }] },
    ...(p.infCpl ? { infAdic: { infCpl: txt(p.infCpl, 5000) } } : {}),
  };
  if (!infNFe.emit.IE) throw new Error("Falta a inscrição estadual do produtor nos dados do emitente.");
  return { infNFe, ambiente, referencia };
}

// ---------- leitura do XML (nfeProc ou NFe) ----------
const xp = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, removeNSPrefix: true, isArray: (n) => ["det", "dup", "detPag"].includes(n) });
const n = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
export function lerXmlNFe(xml) {
  const j = xp.parse(String(xml || ""));
  const proc = j.nfeProc || {};
  const nfe = proc.NFe || j.NFe;
  const inf = nfe && nfe.infNFe;
  if (!inf) throw new Error("Este arquivo não é o XML de uma NF-e.");
  const ide = inf.ide || {}, emit = inf.emit || {}, dest = inf.dest || {}, tot = (inf.total || {}).ICMSTot || {};
  const prot = (proc.protNFe || {}).infProt || {};
  const chave = String(prot.chNFe || inf["@Id"] || "").replace(/\D/g, "");
  return {
    chave,
    numero: String(ide.nNF || ""), serie: String(ide.serie || ""), data: String(ide.dhEmi || ide.dEmi || "").slice(0, 10),
    natOp: ide.natOp || "", tpNF: n(ide.tpNF), ambiente: n(ide.tpAmb) === 1 ? "producao" : "homologacao",
    emit: { doc: emit.CNPJ || emit.CPF || "", nome: emit.xNome || "", ie: emit.IE || "", uf: (emit.enderEmit || {}).UF || "", mun: (emit.enderEmit || {}).xMun || "" },
    dest: { doc: dest.CNPJ || dest.CPF || dest.idEstrangeiro || "", nome: dest.xNome || "", ie: dest.IE || "", uf: (dest.enderDest || {}).UF || "", mun: (dest.enderDest || {}).xMun || "" },
    valor: n(tot.vNF),
    itens: (inf.det || []).map((d) => {
      const p = d.prod || {};
      return { codigo: p.cProd || "", descricao: p.xProd || "", ncm: p.NCM || "", cfop: p.CFOP || "", unid: p.uCom || "", qtd: n(p.qCom), vUnit: n(p.vUnCom), valor: n(p.vProd) };
    }),
    dups: (((inf.cobr || {}).dup) || []).map((d) => ({ n: d.nDup || "", venc: d.dVenc || "", valor: n(d.vDup) })),
    infCpl: ((inf.infAdic || {}).infCpl || "").slice(0, 2000),
    protocolo: prot.nProt || "", autorizada: n(prot.cStat) === 100 || n(prot.cStat) === 150,
  };
}

// ---------- pedido de emissão no formato da Notaas (POST /nfe/emitir) ----------
// Usa a montagem acima para conferir tudo e calcular os valores; a Notaas cuida do número da nota.
export function montarNotaas(em, p, { serie, agora = Date.now() } = {}) {
  const docE = so(em.cpfCnpj);
  const ser = Number(serie) || (docE.length === 11 ? 920 : 1);
  const { infNFe: n } = montarNFe(em, p, { numero: 1, serie: ser, ambiente: "", agora });
  const ide = n.ide, d = n.dest, de = d.enderDest, pr = n.det[0].prod, ic = n.det[0].imposto.ICMS, tr = n.transp, pg = n.pag.detPag[0];
  const g = Object.values(ic)[0];
  const exterior = de.UF === "EX";
  const item = {
    descricao: pr.xProd, codigo: pr.cProd, ncm: pr.NCM, cfop: pr.CFOP,
    quantidade: pr.qCom, valorUnitario: pr.vUnCom, valorTotal: pr.vProd,
    unidade: "KG", unidadeTributavel: "KG", quantidadeTributavel: pr.qTrib, valorUnitarioTributavel: pr.vUnTrib,
    origem: 0, cst: g.CST, cstPis: "08", cstCofins: "08",
    ...(g.CST === "00" || g.CST === "20" ? { aliquotaIcms: g.pICMS } : {}),
    ...(g.CST === "20" ? { percentualReducaoBc: g.pRedBC } : {}),
    ...(g.CST === "51" ? { percentualDiferimento: 100 } : {}),
    ...(pr.xPed ? { pedidoCompra: pr.xPed } : {}),
  };
  const t = tr.transporta;
  const corpo = {
    modelo: 55, serie: ser, naturezaOperacao: ide.natOp, dataEmissao: ide.dhEmi, dataSaida: ide.dhSaiEnt,
    destinoOperacao: ide.idDest, consumidorFinal: ide.indFinal, presencaComprador: 9,
    dest: {
      ...(d.CNPJ ? { cnpj: d.CNPJ } : d.CPF ? { cpf: d.CPF } : { idEstrangeiro: d.idEstrangeiro }),
      nome: d.xNome, indicadorIE: d.indIEDest, ...(d.IE ? { ie: d.IE } : {}), ...(d.email ? { email: d.email } : {}),
      endereco: {
        logradouro: de.xLgr, numero: de.nro, ...(de.xCpl ? { complemento: de.xCpl } : {}), bairro: de.xBairro,
        codigoMunicipio: Number(de.cMun), cidade: de.xMun, uf: de.UF, ...(de.CEP ? { cep: de.CEP } : {}),
        ...(exterior ? { codigoPais: Number(de.cPais), pais: de.xPais } : {}),
      },
    },
    items: [item],
    pagamentos: [{ tipoPagamento: pg.tPag, valor: pg.vPag, ...(pg.xPag ? { descricaoPagamento: pg.xPag } : {}) }],
    transporte: {
      modalidadeFrete: tr.modFrete,
      ...(t ? { transportadora: { ...(t.CNPJ ? { cnpj: t.CNPJ } : {}), ...(t.CPF ? { cpf: t.CPF } : {}), ...(t.xNome ? { nome: t.xNome } : {}), ...(t.IE ? { ie: t.IE } : {}), ...(t.xEnder ? { endereco: t.xEnder } : {}), ...(t.xMun ? { cidade: t.xMun } : {}), ...(t.UF ? { uf: t.UF } : {}) } } : {}),
      ...(tr.veicTransp ? { veiculo: { placa: tr.veicTransp.placa, ...(tr.veicTransp.UF ? { uf: tr.veicTransp.UF } : {}) } } : {}),
      volumes: tr.vol.map((v) => ({ quantidade: v.qVol, especie: v.esp, pesoLiquido: v.pesoL, pesoBruto: v.pesoB })),
    },
    ...(n.cobr ? { cobranca: {
      fatura: { valorOriginal: n.cobr.fat.vOrig, desconto: 0, valorLiquido: n.cobr.fat.vLiq },
      parcelas: n.cobr.dup.map((x) => ({ numero: x.nDup, vencimento: x.dVenc, valor: x.vDup })),
    } } : {}),
    ...(n.infAdic ? { infCpl: n.infAdic.infCpl } : {}),
  };
  return { corpo, resumo: { natOp: ide.natOp, data: ide.dhEmi.slice(0, 10), valor: n.total.ICMSTot.vNF, serie: ser, item: { descricao: pr.xProd, ncm: pr.NCM, cfop: pr.CFOP, vUnit: pr.vUnCom, valor: pr.vProd } } };
}
