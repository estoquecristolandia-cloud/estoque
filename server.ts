import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  verifyFirebaseToken,
  fetchAuthoritativeProductsFromFirestore,
  validateSnapshotAgainstAuthoritativeProducts,
  executeAuthoritativeCalculation,
} from './src/services/aiBackendContext';
import { Product } from './src/types';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '10mb' }));

const GEMINI_TEXT_MODEL = 'gemini-4-hydrogen';
const GEMINI_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

// Inicialização segura do Gemini (servidor-only)
let genAI: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    genAI = null;
    cachedApiKey = undefined;
    return null;
  }

  if (!genAI || cachedApiKey !== apiKey) {
    try {
      genAI = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      cachedApiKey = apiKey;
    } catch (err) {
      console.warn('Erro ao instanciar GoogleGenAI:', err);
      genAI = null;
      cachedApiKey = undefined;
    }
  }
  return genAI;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function classifyGeminiError(err: any): { status: number; code: string; message: string } {
  const rawMessage = String(err?.message || err || '');
  const lower = rawMessage.toLowerCase();
  const rawStatus = Number(err?.status || err?.statusCode || 0);

  if (lower.includes('timeout') || err?.name === 'AbortError') {
    return {
      status: 504,
      code: 'GEMINI_TIMEOUT',
      message: 'O serviço Gemini demorou para responder. Tente novamente em instantes.',
    };
  }

  if (
    rawStatus === 403 ||
    lower.includes('permission_denied') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    (rawStatus === 400 && lower.includes('api key'))
  ) {
    return {
      status: rawStatus === 400 ? 400 : 403,
      code: 'GEMINI_AUTH_ERROR',
      message: 'Chave da API Gemini inválida ou sem permissão. Verifique a chave em Settings > Secrets.',
    };
  }

  if (rawStatus === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      status: 429,
      code: 'GEMINI_QUOTA_EXCEEDED',
      message: 'Limite de uso ou cota da API Gemini atingido. Aguarde alguns instantes ou verifique o plano em Settings > Secrets.',
    };
  }

  if (rawStatus === 404 || lower.includes('not_found')) {
    return {
      status: 404,
      code: 'GEMINI_MODEL_NOT_FOUND',
      message: 'Modelo Gemini indisponível ou não encontrado para esta solicitação.',
    };
  }

  return {
    status: 500,
    code: 'GEMINI_SERVER_ERROR',
    message: 'Falha ao processar solicitação com a API Gemini.',
  };
}

// Rate limiters em memória
const askRateLimitMap = new Map<string, { count: number; resetTime: number }>();
const ASK_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const ASK_RATE_LIMIT_MAX_REQUESTS = 30;

const audioRateLimitMap = new Map<string, { count: number; resetTime: number }>();
const AUDIO_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const AUDIO_RATE_LIMIT_MAX_REQUESTS = 10;
const AUDIO_MAX_BASE64_LENGTH = 2.5 * 1024 * 1024; // ~2.5MB base64 (~1.8MB áudio binário)
const AUDIO_MAX_DURATION_SECONDS = 60;

const receiptRateLimitMap = new Map<string, { count: number; resetTime: number }>();
const RECEIPT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RECEIPT_RATE_LIMIT_MAX_REQUESTS = 15;
const IMAGE_MAX_BASE64_LENGTH = 8 * 1024 * 1024; // ~8MB base64 (~6MB imagem)

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/ogg',
  'audio/aac',
  'audio/flac',
]);

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

function checkRateLimit(
  map: Map<string, { count: number; resetTime: number }>,
  key: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const entry = map.get(key);
  if (entry && now < entry.resetTime) {
    if (entry.count >= maxRequests) {
      return false;
    }
    entry.count += 1;
    return true;
  }
  map.set(key, { count: 1, resetTime: now + windowMs });
  return true;
}

// Healthcheck endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    aiModel: GEMINI_TEXT_MODEL,
    transcribeModel: GEMINI_TRANSCRIBE_MODEL,
    timestamp: new Date().toISOString(),
  });
});

// Endpoint seguro de consulta do Assistente IA com autoridade no backend
app.post('/api/ai/ask', async (req, res) => {
  try {
    const { prompt, user, inventorySnapshot } = req.body;

    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'A pergunta (prompt) é obrigatória.' });
    }

    const cleanPrompt = prompt.trim();
    if (cleanPrompt.length > 4000) {
      return res.status(400).json({ error: 'A pergunta excede o limite máximo de 4000 caracteres.' });
    }

    // 1. Validação de autenticação Firebase (ID Token)
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const idToken = bearerToken || req.body?.idToken;

    if (!idToken) {
      return res.status(401).json({
        error: 'Sua sessão expirou ou não foi reconhecida. Saia do sistema e entre novamente.',
        code: 'AUTH_REQUIRED',
      });
    }

    const verifiedUser = await verifyFirebaseToken(idToken);
    if (!verifiedUser) {
      return res.status(401).json({
        error: 'Sua sessão expirou ou não foi reconhecida. Saia do sistema e entre novamente.',
        code: 'AUTH_REQUIRED',
      });
    }

    const clientKey = verifiedUser.uid || req.ip || 'anonymous';
    if (!checkRateLimit(askRateLimitMap, clientKey, ASK_RATE_LIMIT_MAX_REQUESTS, ASK_RATE_LIMIT_WINDOW_MS)) {
      return res.status(429).json({
        error: 'Limite de consultas ao assistente atingido (máx. 30 por minuto). Aguarde alguns segundos.',
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    // 2. Validação básica de presença de snapshot
    if (!inventorySnapshot || !Array.isArray(inventorySnapshot.products) || inventorySnapshot.products.length === 0) {
      return res.status(400).json({
        error: 'Snapshot de inventário incompleto ou ausente.',
        code: 'INVALID_SNAPSHOT',
      });
    }

    // 3. Obtenção de produtos autoritativos diretamente do Firestore
    let authoritativeProducts: Product[] = [];
    try {
      authoritativeProducts = await fetchAuthoritativeProductsFromFirestore(idToken);
    } catch (fetchErr: any) {
      console.error('Falha ao obter produtos oficiais no Firestore via REST:', fetchErr?.message || fetchErr);
      return res.status(500).json({
        error: 'Falha na comunicação com o banco de dados oficial do Firestore. Tente novamente em instantes.',
        code: 'FIRESTORE_FETCH_FAILED',
      });
    }

    // 4. Validação integral do snapshot contra os dados autoritativos do Firestore
    const validation = validateSnapshotAgainstAuthoritativeProducts(inventorySnapshot.products, authoritativeProducts);
    if (!validation.valid && validation.error) {
      if (validation.error.code === 'STALE_INVENTORY_CONTEXT') {
        return res.status(409).json({
          error: validation.error.message,
          code: 'STALE_INVENTORY_CONTEXT',
          details: validation.error.details,
        });
      }
      return res.status(400).json({
        error: validation.error.message,
        code: validation.error.code,
        details: validation.error.details,
      });
    }

    // 5. Execução do cálculo determinístico com dados autoritativos no backend
    const rawMovements = inventorySnapshot.movements || inventorySnapshot.recentMovementsSample || [];
    const authoritativeResult = executeAuthoritativeCalculation(
      cleanPrompt,
      authoritativeProducts,
      rawMovements,
      inventorySnapshot.meals || [],
      inventorySnapshot.dailyKit,
      inventorySnapshot.missionaries || [],
      inventorySnapshot.inventoryAudits || [],
      inventorySnapshot.inventorySessions || []
    );

    const ai = getGeminiClient();

    if (!ai || !process.env.GEMINI_API_KEY) {
      // Retorna resultado autoritativo validado sem camada narrativa Gemini
      return res.json({
        summary: authoritativeResult.summary,
        detailedAnalysis: authoritativeResult.detailedAnalysis,
        insights: authoritativeResult.insights,
        suggestedFollowUps: authoritativeResult.suggestedFollowUps,
        confidence: authoritativeResult.confidence,
        confidenceReason: authoritativeResult.confidenceReason,
        mode: 'deterministic_validated',
        contextValidated: true,
      });
    }

    const activeDepartment = inventorySnapshot.activeDepartment === 'dml' ? 'dml' : 'alimentacao';

    const systemInstruction = `Você é o Assistente Especialista de Inteligência Operacional do Almoxarifado da Cristolândia — Centro de Formação e Assistência Social (Luís Eduardo Magalhães / BA).
Sua missão é fornecer respostas precisas, claras, executivas e sem NENHUMA ambiguidade para a liderança (Pr. Huberto, Missª. Débora), a equipe de cozinha (Chefe Marcos), as casas missionárias e a gestão do estoque (Marconi Castro).

DIRETRIZES FUNDAMENTAIS PARA ELIMINAR CONFUSÕES:
1. DISTINÇÃO CLARA ENTRE "ESTOQUE ATUAL" E "SAÍDAS HISTÓRICAS":
   - Se a pergunta do usuário for sobre SALDO, ESTOQUE ATUAL, "COMO ESTÁ O ESTOQUE", "O QUE TEMOS", "QUANTOS DIAS VAI DURAR" ou a situação dos produtos:
     NUNCA diga que o estoque é zero só porque não houve saídas no período! Consulte sempre o 'deterministicCalculation' para informar o saldo físico real atualizado.
   - Só informe histórico de saídas/consumo quando o usuário perguntar explicitamente por "saídas", "consumo", "retiradas", "o que gastou" ou o que uma pessoa/setor retirou.
   - Quando perguntado sobre "entradas", "compras" ou "doações", foque nos insumos recebidos no almoxarifado.

2. FIDELIDADE MATEMÁTICA ABSOLUTA:
   - NUNCA invente números, pessoas, datas ou produtos. Mantenha os valores numéricos, saldos e cálculos exatamente iguais aos apurados deterministicamente em 'deterministicCalculation'.
   - O sistema gerencia dois módulos departamentais principais: Alimentação (14 itens essenciais base) e DML (Higiene Pessoal dos Acolhidos, Lavanderia e Limpeza Predial). Departamento ativo na tela do usuário: ${activeDepartment === 'dml' ? 'DML (Higiene e Limpeza)' : 'Alimentação e Suprimentos'}.

3. PARÂMETROS OPERACIONAIS ALINHADOS DA UNIDADE:
   - Flocão de Milho (Cuscuz): Preparo fixo e padronizado às quartas-feiras e aos domingos, utilizando rigorosamente 20 pacotes por preparo (= 40 pacotes/semana). Não consome nos outros dias da semana.
   - Milho Pipoca: Consumo eventual / baseado em eventos comemorativos. Não deve ser descontado automaticamente do kit diário.
   - Padaria: Produção diária conduzida por Fernando Pates (consome Farinha de Trigo, Margarina e Sal Refinado).
   - Cozinha Geral: Liderada pelo Chefe Marcos (Marcus Vinicius), responsável pelas 4 refeições diárias dos acolhidos.
   - Itens de Demanda Multissetorial: Leite Integral, Margarina/Manteiga, Óleo de Soja e Sal Refinado são compartilhados entre Cozinha, Padaria e Casas Missionárias (incluindo Cestas Básicas: Lana & Joabe, Marcos & Fabíola, Tainã, Pr. Jeferson & Esposa, Missionário Cristiano).
   - Refeições Servidas: Medem o atendimento social e pratos servidos a pessoas; NÃO representam baixa de ingredientes quilo a quilo.
   - Marcos Zero Oficiais: Alimentação em 21/08/2026 às 17:30; DML em 21/09/2026.
   - Café Torrado e Moído (250g) & Setor ADM: O preço unitário oficial de referência é R$ 18,00 por pacote (250g). Ao responder sobre média de consumo, consumo mensal ou gastos com café para a Administração, informe SEMPRE o volume físico (pacotes e kg), o valor financeiro total e a média mensal/semanal calculada no deterministicCalculation.

4. TAMANHO E FORMATO DA RESPOSTA:
   - Seja objetivo e executivo: mantenha "summary" em 1 ou 2 parágrafos diretos com números-chave em negrito (**valor**), e "detailedAnalysis" bem estruturado em Markdown ('###', tabelas '|' e marcadores '•').
   - Retorne estritamente JSON válido conforme o schema configurado.`;

    const contextPayload = {
      userQuestion: cleanPrompt,
      activeDepartment,
      requester: user?.displayName || verifiedUser?.email || 'Equipe Cristolândia',
      currentSystemDate: new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' }),
      deterministicCalculation: authoritativeResult,
      authoritativeProductsCount: authoritativeProducts.length,
      contextValidated: true,
    };

    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: GEMINI_TEXT_MODEL,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Analise a pergunta do usuário e os dados autoritativos validados abaixo e retorne o JSON estruturado:\n\n${JSON.stringify(contextPayload, null, 2)}`,
                },
              ],
            },
          ],
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: {
                  type: Type.STRING,
                  description: 'Resumo executivo claro, afirmativo e objetivo em 1 ou 2 parágrafos, destacando números essenciais em negrito.',
                },
                detailedAnalysis: {
                  type: Type.STRING,
                  description: 'Análise estruturada em Markdown (com subtítulos ###, tabelas alinhadas e marcadores claros).',
                },
                insights: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '2 a 3 conclusões práticas ou recomendações operacionais diretas.',
                },
                suggestedFollowUps: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '2 perguntas inteligentes de continuação.',
                },
                confidence: {
                  type: Type.STRING,
                  description: 'Nível de confiança: high, medium ou low.',
                },
                confidenceReason: {
                  type: Type.STRING,
                  description: 'Justificativa direta baseada na base de dados auditada.',
                },
              },
              required: ['summary', 'detailedAnalysis', 'insights', 'suggestedFollowUps', 'confidence', 'confidenceReason'],
            },
          },
        }),
        25000,
        'Timeout de resposta do Gemini'
      );

      const responseText = (response.text || '').trim();
      let parsedData: any = null;
      if (responseText) {
        try {
          parsedData = JSON.parse(responseText);
        } catch {
          const cleanJson = responseText
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/```\s*$/i, '')
            .trim();
          parsedData = JSON.parse(cleanJson);
        }
      }

      if (parsedData && parsedData.summary) {
        const normalizedConfidence =
          parsedData.confidence === 'high' || parsedData.confidence === 'medium' || parsedData.confidence === 'low'
            ? parsedData.confidence
            : authoritativeResult.confidence;

        return res.json({
          summary: parsedData.summary,
          detailedAnalysis: parsedData.detailedAnalysis || authoritativeResult.detailedAnalysis,
          insights: Array.isArray(parsedData.insights) && parsedData.insights.length > 0 ? parsedData.insights : authoritativeResult.insights,
          suggestedFollowUps:
            Array.isArray(parsedData.suggestedFollowUps) && parsedData.suggestedFollowUps.length > 0
              ? parsedData.suggestedFollowUps
              : authoritativeResult.suggestedFollowUps,
          confidence: normalizedConfidence,
          confidenceReason: parsedData.confidenceReason || authoritativeResult.confidenceReason,
          mode: 'gemini_enhanced',
          model: GEMINI_TEXT_MODEL,
          contextValidated: true,
        });
      }

      // Se resposta veio vazia sem exceção, mantém resultado autoritativo
      return res.json({
        summary: authoritativeResult.summary,
        detailedAnalysis: authoritativeResult.detailedAnalysis,
        insights: authoritativeResult.insights,
        suggestedFollowUps: authoritativeResult.suggestedFollowUps,
        confidence: authoritativeResult.confidence,
        confidenceReason: authoritativeResult.confidenceReason,
        mode: 'deterministic_fallback',
        contextValidated: true,
      });
    } catch (geminiErr: any) {
      const classified = classifyGeminiError(geminiErr);
      console.error('Erro na camada Gemini em /api/ai/ask:', geminiErr?.message || geminiErr);
      return res.status(classified.status).json({
        error: classified.message,
        code: classified.code,
        details: geminiErr?.message || String(geminiErr),
        authoritativeFallback: {
          summary: authoritativeResult.summary,
          detailedAnalysis: authoritativeResult.detailedAnalysis,
          insights: authoritativeResult.insights,
          suggestedFollowUps: authoritativeResult.suggestedFollowUps,
          confidence: authoritativeResult.confidence,
          confidenceReason: authoritativeResult.confidenceReason,
          mode: 'deterministic_validated',
          contextValidated: true,
        },
      });
    }
  } catch (err: any) {
    console.error('Erro no processamento da IA no servidor:', err?.message || err);
    return res.status(500).json({
      error: 'Erro interno ao processar a consulta de IA.',
      code: 'SERVER_ERROR',
      message: err?.message,
    });
  }
});

// Endpoint seguro de transcrição de voz via áudio gravado (com autenticação, limite de taxa e tamanho)
app.post('/api/ai/transcribe-audio', async (req, res) => {
  try {
    // 1. Validação de Autenticação Firebase (ID Token)
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const idToken = bearerToken || req.body?.idToken;

    if (!idToken) {
      return res.status(401).json({
        error: 'Autenticação necessária para transcrição de áudio.',
        code: 'AUTH_REQUIRED',
      });
    }

    const verifiedUser = await verifyFirebaseToken(idToken);
    if (!verifiedUser) {
      return res.status(401).json({
        error: 'Sessão inválida ou expirada. Faça login novamente.',
        code: 'INVALID_TOKEN',
      });
    }

    // 2. Proteção de Rate Limiting (por UID ou IP)
    const clientKey = verifiedUser.uid || req.ip || 'anonymous';
    if (!checkRateLimit(audioRateLimitMap, clientKey, AUDIO_RATE_LIMIT_MAX_REQUESTS, AUDIO_RATE_LIMIT_WINDOW_MS)) {
      return res.status(429).json({
        error: 'Limite de transcrições de áudio atingido (máx. 10 por minuto). Aguarde alguns segundos.',
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    // 3. Validação de Payload, Tamanho, MIME e Duração
    const { audioBase64, mimeType, durationSeconds } = req.body;
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      return res.status(400).json({ error: 'Nenhum dado de áudio válido recebido.' });
    }

    if (audioBase64.length > AUDIO_MAX_BASE64_LENGTH) {
      return res.status(400).json({
        error: `O áudio excede o limite máximo permitido de ${Math.round(AUDIO_MAX_BASE64_LENGTH / (1024 * 1024))}MB.`,
        code: 'AUDIO_SIZE_LIMIT_EXCEEDED',
      });
    }

    if (typeof durationSeconds === 'number' && durationSeconds > AUDIO_MAX_DURATION_SECONDS) {
      return res.status(400).json({
        error: `O áudio ultrapassa a duração máxima permitida de ${AUDIO_MAX_DURATION_SECONDS} segundos.`,
        code: 'AUDIO_DURATION_LIMIT_EXCEEDED',
      });
    }

    const cleanMimeType = (typeof mimeType === 'string' ? mimeType : 'audio/webm').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_AUDIO_MIME_TYPES.has(cleanMimeType)) {
      return res.status(400).json({
        error: `Formato de áudio não suportado (${cleanMimeType}).`,
        code: 'UNSUPPORTED_AUDIO_MIME',
      });
    }

    const ai = getGeminiClient();
    if (!ai || !process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'Serviço de IA não configurado para transcrição de áudio. Por favor, digite a pergunta.',
        code: 'GEMINI_NOT_CONFIGURED',
      });
    }

    const response = await withTimeout(
      ai.models.generateContent({
        model: GEMINI_TRANSCRIBE_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: cleanMimeType,
                data: audioBase64,
              },
            },
            {
              text: `Transcreva com total fidelidade este áudio em português brasileiro (pt-BR).
Contexto: pergunta ou comando sobre estoque da Cristolândia (Luís Eduardo Magalhães / BA), produtos alimentícios ou de limpeza/DML (arroz, feijão, flocão de milho, leite, açúcar, café, água sanitária, sabão em pó), responsáveis (Pr. Huberto, Missª. Débora, Pr. Jeferson, Cristiano, Renê, Marconi, Marcos, Fernando) ou setores (Cozinha, Padaria, Refeitório, Lavanderia, Administração).

REGRAS:
1. Retorne APENAS o texto transcrito, sem aspas, sem markdown e sem comentários.
2. Se o áudio for apenas silêncio ou ruído sem fala compreensível, retorne exatamente: VAZIO`,
            },
          ],
        },
      }),
      25000,
      'Timeout na transcrição de áudio com Gemini'
    );

    let transcribedText = response.text ? response.text.trim() : '';
    transcribedText = transcribedText.replace(/^["'“”«»]|["'“”«»]$/g, '').trim();

    if (transcribedText === 'VAZIO' || !transcribedText) {
      return res.json({ text: '', empty: true, model: GEMINI_TRANSCRIBE_MODEL });
    }

    return res.json({ text: transcribedText, empty: false, model: GEMINI_TRANSCRIBE_MODEL });
  } catch (err: any) {
    console.error('Erro na transcrição de áudio:', err?.message || err);
    const classified = classifyGeminiError(err);
    return res.status(classified.status).json({
      error: classified.message,
      code: classified.code,
      details: err?.message || String(err),
    });
  }
});

// Endpoint com Gemini Vision (Gemini 4 Hydrogen Multimodal) para leitura inteligente de Nota Fiscal / Recibo de Doações por Foto
app.post('/api/ai/parse-receipt', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const idToken = bearerToken || req.body?.idToken;

    if (!idToken) {
      return res.status(401).json({
        error: 'Autenticação necessária para leitura de notas fiscais.',
        code: 'AUTH_REQUIRED',
      });
    }

    const verifiedUser = await verifyFirebaseToken(idToken);
    if (!verifiedUser) {
      return res.status(401).json({
        error: 'Sessão inválida ou expirada.',
        code: 'INVALID_TOKEN',
      });
    }

    const clientKey = verifiedUser.uid || req.ip || 'anonymous';
    if (!checkRateLimit(receiptRateLimitMap, clientKey, RECEIPT_RATE_LIMIT_MAX_REQUESTS, RECEIPT_RATE_LIMIT_WINDOW_MS)) {
      return res.status(429).json({
        error: 'Limite de leituras de notas atingido (máx. 15 por minuto). Aguarde alguns segundos.',
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    const { imageBase64, mimeType, catalogProducts } = req.body;
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Nenhuma imagem recebida.' });
    }

    if (imageBase64.length > IMAGE_MAX_BASE64_LENGTH) {
      return res.status(400).json({
        error: 'A imagem excede o limite máximo permitido (6MB). Tente uma foto mais compacta.',
        code: 'IMAGE_SIZE_LIMIT_EXCEEDED',
      });
    }

    const cleanMime = (typeof mimeType === 'string' ? mimeType : 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(cleanMime)) {
      return res.status(400).json({
        error: `Formato de imagem não suportado (${cleanMime}). Envie JPG, PNG, WEBP ou HEIC.`,
        code: 'UNSUPPORTED_IMAGE_MIME',
      });
    }

    const ai = getGeminiClient();
    if (!ai || !process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'Serviço de IA não configurado para leitura visual. Verifique Settings > Secrets.',
        code: 'GEMINI_NOT_CONFIGURED',
      });
    }

    const safeCatalog = Array.isArray(catalogProducts)
      ? catalogProducts
          .slice(0, 100)
          .filter((p: any) => p && typeof p.id === 'string' && typeof p.name === 'string')
          .map((p: any) => ({
            id: p.id.slice(0, 80),
            name: p.name.slice(0, 120),
            unit: typeof p.unit === 'string' ? p.unit.slice(0, 20) : 'un',
          }))
      : [];

    const catalogContext =
      safeCatalog.length > 0
        ? `\nCATÁLOGO OFICIAL DO ESTOQUE (se houver correspondência clara, preencha matchedProductId com o 'id' exato abaixo; caso contrário, deixe string vazia ""):\n${JSON.stringify(safeCatalog)}`
        : '';

    const prompt = `Você é o leitor inteligente de notas fiscais, cupons e termos de doação do SIG-Cristolândia (Centro de Formação LEM/BA).
Analise a imagem da nota fiscal, cupom fiscal, recibo ou lista de doação fornecida e extraia rigorosamente os itens de alimentação ou limpeza/DML.
Converta abreviações de cupom fiscal (ex: "ARROZ BR T1 5KG" -> "Arroz Branco 5kg", "AG SANIT 2L" -> "Água Sanitária 2L") para nomes claros em português.
${catalogContext}
Retorne exclusivamente JSON válido conforme o schema configurado.`;

    const response = await withTimeout(
      ai.models.generateContent({
        model: GEMINI_TEXT_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: cleanMime,
                data: imageBase64,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              donorOrStore: {
                type: Type.STRING,
                description: 'Nome da empresa, mercado ou doador identificado (ou Não identificado).',
              },
              date: {
                type: Type.STRING,
                description: 'Data do documento no formato YYYY-MM-DD.',
              },
              type: {
                type: Type.STRING,
                description: 'compra ou doacao.',
              },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING, description: 'Nome claro do produto em português.' },
                    quantity: { type: Type.NUMBER, description: 'Quantidade numérica extraída.' },
                    unit: { type: Type.STRING, description: 'Unidade: kg, un, pct, fardo, cx, litro, frasco, rolo ou galão.' },
                    estimatedUnitPrice: { type: Type.NUMBER, description: 'Preço unitário em reais (0 se não constar).' },
                    matchedProductId: { type: Type.STRING, description: 'ID correspondente do catálogo oficial, ou vazio se incerto.' },
                  },
                  required: ['name', 'quantity', 'unit', 'estimatedUnitPrice'],
                },
              },
              totalAmount: {
                type: Type.NUMBER,
                description: 'Valor total da nota/cupom (0 se doação sem valor).',
              },
              confidenceNotes: {
                type: Type.STRING,
                description: 'Observações sobre legibilidade ou itens identificados.',
              },
            },
            required: ['donorOrStore', 'date', 'type', 'items', 'totalAmount', 'confidenceNotes'],
          },
        },
      }),
      25000,
      'Timeout na leitura visual da nota fiscal com Gemini'
    );

    let rawText = response.text ? response.text.trim() : '{}';
    if (rawText.startsWith('```')) {
      rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    }

    let parsedResult;
    try {
      parsedResult = JSON.parse(rawText);
    } catch {
      parsedResult = {
        donorOrStore: 'Leitura manual necessária',
        date: new Date().toISOString().split('T')[0],
        type: 'compra',
        items: [],
        totalAmount: 0,
        confidenceNotes: 'A IA identificou a imagem mas sugeriu conferência manual dos itens.',
      };
    }

    return res.json({
      success: true,
      model: GEMINI_TEXT_MODEL,
      data: parsedResult,
    });
  } catch (err: any) {
    console.error('Erro na extração de nota fiscal com Gemini Vision:', err);
    const classified = classifyGeminiError(err);
    return res.status(classified.status).json({
      error: classified.message,
      code: classified.code,
      details: err?.message || String(err),
    });
  }
});

async function startServer() {
  // Servir assets estáticos da pasta public (manifest.json, sw.js, ícones PWA)
  const publicPath = path.join(process.cwd(), 'public');
  app.use(express.static(publicPath));

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, host: '0.0.0.0', port: PORT },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Estoque Cristolândia rodando em http://0.0.0.0:${PORT}`);
  });
}

startServer();
