// Lê a foto de um romaneio ou de uma nota fiscal com o Claude e devolve os dados para o app conferir.
// A chave da API fica no Secret Manager (firebase functions:secrets:set ANTHROPIC_API_KEY), nunca no app.
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import Anthropic from "@anthropic-ai/sdk";

initializeApp();
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const MODELO = process.env.MODELO_ROMANEIO || "claude-opus-5-5";
const TIPOS = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const PROMPT_ROMANEIO = `Esta é a foto de um romaneio de carga de grãos (ticket de pesagem de armazém/cerealista no Brasil). Leia os dados e responda SOMENTE com um objeto JSON com estas chaves (use null quando não aparecer; números sem separador de milhar, ponto como decimal; pesos em kg; percentuais como número):
{"numero":string|null,"data":"AAAA-MM-DD"|null,"placa":string|null,"motorista":string|null,"destino":string|null (nome do armazém/empresa),"produto":string|null,"bruto":number|null,"tara":number|null,"umidade":number|null,"impureza":number|null,"avariados":number|null,"descontoKg":number|null (soma de todos os descontos em kg, se o romaneio mostrar),"liquido":number|null (peso líquido final, já com descontos, em kg),"obs":string|null (qualquer dado relevante que não coube acima, ex. talhão ou fazenda escrito no romaneio)}
Se a imagem não for um romaneio, responda {} .
Exemplo: {"numero":"12345","data":"2027-02-14","placa":"QBA1C23","motorista":null,"destino":"Armazém X","produto":"Soja","bruto":48200,"tara":15300,"umidade":15.2,"impureza":1.1,"avariados":null,"descontoKg":620,"liquido":32280,"obs":null}`;

const PROMPT_NOTA = `Esta é a foto de uma nota fiscal ou comprovante de compra de uma fazenda no Brasil (DANFE de NF-e, NFC-e, cupom fiscal, nota de serviço ou recibo). Leia e responda SOMENTE com um objeto JSON com estas chaves (null quando não aparecer; números sem separador de milhar, ponto como decimal; valores em reais):
{"fornecedor":string|null (nome de quem vendeu/emitiu),"cnpj":string|null (CNPJ ou CPF do emitente),"numero":string|null (número da nota),"data":"AAAA-MM-DD"|null (data de emissão),"total":number|null (valor total da nota),"itens":string|null (resumo curto do que foi comprado, até 80 caracteres),"categoria":uma destas: "Sementes", "Fertilizantes", "Defensivos", "Combustível", "Máquinas e serviços", "Mão de obra", "Arrendamento", "Frete e armazenagem", "Administrativo", "Outros" ou null,"parcelas":[{"vencimento":"AAAA-MM-DD","valor":number}] (duplicatas/fatura/boletos; lista vazia se for à vista)}
Se a imagem não for uma nota ou comprovante, responda {} .
Exemplo: {"fornecedor":"Agropecuária Exemplo Ltda","cnpj":"12.345.678/0001-90","numero":"004512","data":"2026-11-03","total":18450.5,"itens":"Óleo lubrificante 15W40, filtros","categoria":"Máquinas e serviços","parcelas":[{"vencimento":"2026-12-03","valor":9225.25},{"vencimento":"2027-01-03","valor":9225.25}]}`;

// Cada tipo de documento: texto para o Claude e aba que a pessoa precisa ter.
const DOCS = {
  romaneio: { prompt: PROMPT_ROMANEIO, aba: "romaneios" },
  nota: { prompt: PROMPT_NOTA, aba: "custos" },
};

export const lerDocumento = onCall(
  { region: "southamerica-east1", secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: "512MiB", maxInstances: 5 },
  async (req) => {
    if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com sua conta.");
    const { fid, imagem, tipo, doc = "romaneio" } = req.data || {};
    const D = DOCS[doc];
    if (!D) throw new HttpsError("invalid-argument", "Tipo de documento desconhecido.");
    if (typeof fid !== "string" || !fid || typeof imagem !== "string") throw new HttpsError("invalid-argument", "Faltou a foto.");
    if (imagem.length > 7_000_000) throw new HttpsError("invalid-argument", "Foto grande demais.");
    const mediaType = TIPOS.includes(tipo) ? tipo : "image/jpeg";

    // Só quem é da fazenda e tem a aba do documento (ou é administrador) pode usar.
    const m = await getFirestore().doc(`fazendas/${fid}/membros/${req.auth.uid}`).get();
    const d = m.exists ? m.data() : null;
    if (!d || !(d.papel === "admin" || (d.abas || []).includes(D.aba))) throw new HttpsError("permission-denied", "Sem acesso a esta aba.");

    const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() });
    let response;
    try {
      response = await client.messages.create({
        model: MODELO,
        max_tokens: 16000,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: imagem } },
            { type: "text", text: D.prompt },
          ],
        }],
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError) throw new HttpsError("resource-exhausted", "Muitas leituras seguidas.");
      if (error instanceof Anthropic.AuthenticationError) { console.error("Chave da API Anthropic inválida"); throw new HttpsError("failed-precondition", "Leitura por IA mal configurada."); }
      if (error instanceof Anthropic.APIError) { console.error(`API ${error.status}: ${error.message}`); throw new HttpsError("unavailable", "A leitura por IA falhou. Tente de novo."); }
      throw error;
    }
    if (response.stop_reason === "refusal") return {};
    let text = "";
    for (const block of response.content) if (block.type === "text") text += block.text;
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a < 0 || b < a) return {};
    try {
      const j = JSON.parse(text.slice(a, b + 1));
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch {
      return {};
    }
  }
);
