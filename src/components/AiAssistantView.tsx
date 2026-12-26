import React, { useState, useEffect, useRef } from 'react';
import {
  Product,
  StockMovement,
  DailyMealRecord,
  DailyKit,
  Missionary,
  InventoryAudit,
  InventorySessionSummary,
  AiAssistantResponse,
  AiQueryAuditLog,
  Department,
} from '../types';
import { askGeminiAiAssistant, getAiAuditLogs } from '../services/aiAssistantService';
import { runAllAiEngineTests } from '../tests/aiStockEngine.test';
import {
  checkVoiceSupport,
  categorizeVoiceError,
  transcribeAudioViaServer,
} from '../services/voiceTranscription';
import { toast } from '../utils/toast';
import { motion, AnimatePresence } from 'motion/react';
import {
  Bot,
  Sparkles,
  Send,
  Mic,
  MicOff,
  Square,
  X,
  Clock,
  ShieldCheck,
  FileText,
  Copy,
  Check,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  CheckCircle2,
  Package,
  Utensils,
  History,
  Lightbulb,
  ArrowRight,
  Printer,
  Scale,
  Calendar,
  Volume2,
  Radio,
  Loader2,
  AudioWaveform,
} from 'lucide-react';
import { exportAiAssistantReportPDF } from '../utils/aiPdfExport';

interface AiAssistantViewProps {
  products: Product[];
  movements: StockMovement[];
  meals: DailyMealRecord[];
  dailyKit: DailyKit;
  missionaries: Missionary[];
  inventoryAudits: InventoryAudit[];
  inventorySessions: InventorySessionSummary[];
  currentUser: { displayName?: string; email?: string; role?: string } | null;
  activeDepartment?: Department;
}

const ALIMENTACAO_QUICK_SUGGESTIONS = [
  { label: '📋 Situação Geral do Estoque', query: 'Como está a situação geral do nosso estoque hoje?' },
  { label: '🚚 Entradas e Compras Recentes', query: 'Quais foram as últimas entradas e compras recebidas no almoxarifado?' },
  { label: '🌽 Flocão de Milho (Cuscuz)', query: 'Qual o estoque e autonomia do flocão de milho para os preparos de quarta e domingo?' },
  { label: '🥖 Padaria (Fernando Pates)', query: 'Como está o consumo e estoque de insumos da padaria do Fernando Pates?' },
  { label: '⚖️ Arroz, Feijão e Macarrão', query: 'Quanto temos em estoque de arroz, feijão e macarrão?' },
  { label: '⚠️ Abaixo do Mínimo', query: 'Quais produtos estão abaixo do estoque mínimo e precisam ser comprados?' },
  { label: '🍽️ Refeições desta semana', query: 'Quantas refeições foram servidas esta semana e qual a média diária?' },
  { label: '👨‍🍳 Consumo da Cozinha (15 dias)', query: 'Quanto a cozinha consumiu nos últimos 15 dias?' },
  { label: '🥛 Leite do Renê (7 dias)', query: 'Quanto de leite o missionário Renê retirou nos últimos 7 dias?' },
  { label: '👤 Retiradas do Pr. Marconi', query: 'Quais produtos o Pr. Marconi retirou este mês?' },
];

const DML_QUICK_SUGGESTIONS = [
  { label: '📋 Situação Geral DML', query: 'Como está a situação geral do estoque de higiene e limpeza hoje?' },
  { label: '🧼 Sabão em Pó & Lavanderia', query: 'Qual o estoque e autonomia do sabão em pó para a lavanderia?' },
  { label: '💧 Água Sanitária & Cloro', query: 'Qual o saldo atual de água sanitária e cloro no DML?' },
  { label: '🧴 Kits de Higiene dos Acolhidos', query: 'Quantos kits de higiene foram distribuídos para os acolhidos recentemente?' },
  { label: '🧻 Papel Higiênico & Sabonete', query: 'Como está o saldo de papel higiênico e sabonetes no DML?' },
  { label: '⚠️ Abaixo do Mínimo no DML', query: 'Quais produtos de higiene e limpeza estão abaixo do estoque mínimo?' },
  { label: '🚚 Entradas e Doações de Limpeza', query: 'Quais foram as últimas entradas de produtos de limpeza no almoxarifado?' },
  { label: '🧹 Desinfetante & Asseio Predial', query: 'Quanto temos de desinfetante e sacos de lixo em estoque?' },
  { label: '👤 Retiradas por Responsável', query: 'Quais produtos de limpeza foram retirados pelos missionários este mês?' },
];

export const AiAssistantView: React.FC<AiAssistantViewProps> = ({
  products,
  movements,
  meals,
  dailyKit,
  missionaries,
  inventoryAudits,
  inventorySessions,
  currentUser,
  activeDepartment = 'alimentacao',
}) => {
  const isDml = activeDepartment === 'dml';
  const quickSuggestions = isDml ? DML_QUICK_SUGGESTIONS : ALIMENTACAO_QUICK_SUGGESTIONS;
  const [query, setQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [currentResponse, setCurrentResponse] = useState<AiAssistantResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [showCalculationBase, setShowCalculationBase] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AiQueryAuditLog[]>([]);
  const [showSelfTestModal, setShowSelfTestModal] = useState(false);
  const [selfTestResults, setSelfTestResults] = useState<{ passed: number; failed: number; results: string[] } | null>(null);
  const [isRunningSelfTest, setIsRunningSelfTest] = useState(false);

  // Estados de Comando de Voz & Gravação de Áudio
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<any>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const responseEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setAuditLogs(getAiAuditLogs());
  }, [currentResponse]);

  // Limpeza de stream de áudio e timer ao desmontar
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
      }
      if (audioStreamRef.current) {
        try {
          audioStreamRef.current.getTracks().forEach((track) => track.stop());
        } catch {}
      }
    };
  }, []);

  const handleRunSelfTest = () => {
    setIsRunningSelfTest(true);
    setShowSelfTestModal(true);
    setTimeout(() => {
      try {
        const res = runAllAiEngineTests();
        setSelfTestResults(res);
      } catch (err: any) {
        toast.error('Erro ao executar bateria de testes: ' + (err.message || 'Falha'));
      } finally {
        setIsRunningSelfTest(false);
      }
    }, 150);
  };

  const handleAsk = async (questionToAsk?: string) => {
    const textToAsk = (questionToAsk || query).trim();
    if (!textToAsk || isLoading) return;

    // Se estiver gravando, parar e descartar
    if (isRecording) {
      cancelVoiceRecording();
    }

    setIsLoading(true);
    setQuery(textToAsk);

    try {
      const response = await askGeminiAiAssistant(
        textToAsk,
        products,
        movements,
        meals,
        dailyKit,
        missionaries,
        inventoryAudits,
        inventorySessions,
        currentUser,
        activeDepartment
      );
      setCurrentResponse(response);
      setShowCalculationBase(true);

      setTimeout(() => {
        responseEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } catch (err: any) {
      toast.error('Erro ao consultar o assistente: ' + (err.message || 'Tente novamente.'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleAsk();
    }
  };

  // Converte Blob de áudio para Base64 puro
  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result as string;
        const base64 = dataUrl.split(',')[1] || '';
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  // Iniciar Gravação Direta de Áudio pelo Microfone
  const startVoiceRecording = async () => {
    if (isRecording) {
      stopVoiceRecording();
      return;
    }

    const voiceSupport = checkVoiceSupport();
    if (!voiceSupport.canRecordVoice && (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)) {
      toast.error('Seu navegador não suporta captura de microfone. Você pode digitar sua pergunta normalmente.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      audioStreamRef.current = stream;
      audioChunksRef.current = [];

      // Detecta formato suportado pelo navegador
      let selectedMimeType = '';
      if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          selectedMimeType = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          selectedMimeType = 'audio/webm';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          selectedMimeType = 'audio/mp4';
        } else if (MediaRecorder.isTypeSupported('audio/ogg')) {
          selectedMimeType = 'audio/ogg';
        }
      }

      const mediaRecorder = selectedMimeType
        ? new MediaRecorder(stream, { mimeType: selectedMimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const chunks = audioChunksRef.current;
        const actualMime = mediaRecorder.mimeType || selectedMimeType || 'audio/webm';
        const audioBlob = new Blob(chunks, { type: actualMime });

        // Libera as faixas do microfone
        if (audioStreamRef.current) {
          audioStreamRef.current.getTracks().forEach((track) => track.stop());
          audioStreamRef.current = null;
        }

        if (audioBlob.size < 800) {
          toast.info('Áudio muito curto. Clique no microfone, fale sua pergunta e clique em Concluir.');
          setIsRecording(false);
          setIsTranscribing(false);
          return;
        }

        setIsTranscribing(true);
        try {
          const result = await transcribeAudioViaServer(audioBlob, actualMime, 25000);
          if (result.text && !result.empty) {
            const recognized = result.text.trim();
            setQuery((prev) => {
              const prevTrimmed = prev.trim();
              return prevTrimmed ? `${prevTrimmed} ${recognized}` : recognized;
            });
            toast.success(`🎙️ Fala transcrita: "${recognized}"`);
            inputRef.current?.focus();
          } else {
            toast.info('Nenhuma fala foi detectada no áudio gravado. Tente falar mais perto do microfone.');
          }
        } catch (err: any) {
          console.error('Falha na transcrição:', err);
          const categorized = categorizeVoiceError(err);
          toast.error(categorized.friendlyMessage);
        } finally {
          setIsTranscribing(false);
          setRecordingSeconds(0);
        }
      };

      // Inicia gravação coletando pedaços a cada 250ms
      mediaRecorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerIntervalRef.current = setInterval(() => {
        setRecordingSeconds((prev) => {
          if (prev >= 60) {
            // Auto-stop aos 60 segundos de gravação contínua
            stopVoiceRecording();
            return 60;
          }
          return prev + 1;
        });
      }, 1000);

      toast.info('🎙️ Gravando áudio... Fale sua pergunta sobre o estoque.');
    } catch (err: any) {
      console.error('Erro ao acessar microfone:', err);
      const categorized = categorizeVoiceError(err);
      toast.error(categorized.friendlyMessage);
      setIsRecording(false);
    }
  };

  // Parar gravação e enviar para transcrição com IA
  const stopVoiceRecording = () => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    setIsRecording(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch (err) {
        console.warn('Erro ao finalizar gravação:', err);
      }
    }
  };

  // Cancelar gravação sem transcrever
  const cancelVoiceRecording = () => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (audioStreamRef.current) {
      try {
        audioStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {}
      audioStreamRef.current = null;
    }
    if (mediaRecorderRef.current) {
      try {
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.onstop = null;
        if (mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {}
    }
    audioChunksRef.current = [];
    setIsRecording(false);
    setIsTranscribing(false);
    setRecordingSeconds(0);
    toast.info('Gravação de voz cancelada.');
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const handleCopyResponse = () => {
    if (!currentResponse) return;
    const textToCopy = `🤖 RESPOSTA DO ASSISTENTE IA — ESTOQUE CRISTOLÂNDIA
Pergunta: "${currentResponse.query}"

RESUMO:
${currentResponse.summary}

DETALHAMENTO:
${currentResponse.detailedAnalysis.replace(/[#*]/g, '')}

BASE DE CÁLCULO:
• Período: ${currentResponse.calculationBase.periodAnalyzed}
• Movimentações auditadas: ${currentResponse.calculationBase.movementsCount}
• Total calculado: ${currentResponse.calculationBase.totalQuantity} ${currentResponse.calculationBase.unit || ''}
${(currentResponse.calculationBase.filtersUsed || []).map((f) => `• Filtro: ${f}`).join('\n')}

Relatório gerado em: ${new Date(currentResponse.timestamp).toLocaleString('pt-BR')}`;

    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    toast.success('Relatório copiado para a área de transferência!');
    setTimeout(() => setCopied(false), 2500);
  };

  const handleExportPDF = () => {
    if (!currentResponse) return;
    try {
      exportAiAssistantReportPDF(currentResponse, isDml);
      toast.success('Relatório Executivo Oficial gerado com sucesso em PDF!');
    } catch (err: any) {
      toast.error('Erro ao gerar PDF: ' + err.message);
    }
  };

  const getConfidenceBadge = (confidence: string) => {
    switch (confidence) {
      case 'high':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Dados 100% Auditados
          </span>
        );
      case 'medium':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            Dados Parciais
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
            Dados Insuficientes
          </span>
        );
    }
  };

  // Renderiza Markdown inline (converte **texto** em negrito limpo sem asteriscos)
  const renderFormattedText = (text?: string | null) => {
    if (!text) return null;
    const parts = text.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={i} className="font-bold text-slate-900 dark:text-white">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return part;
    });
  };

  return (
    <div className="space-y-6">
      {/* HEADER SECTION (PADRÃO BENTO GRID CLARO & INSTITUCIONAL COM SUPORTE A TEMA ESCURO) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm relative overflow-hidden">
        <div className={`absolute top-0 right-0 w-80 h-80 ${isDml ? 'bg-cyan-50 dark:bg-cyan-950/20' : 'bg-emerald-50 dark:bg-emerald-950/20'} rounded-full blur-3xl pointer-events-none -mr-20 -mt-20`} />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className={`inline-flex items-center gap-2 px-3 py-1 rounded-full ${
              isDml
                ? 'bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800'
                : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
            } text-xs font-black uppercase tracking-wider`}>
              <Sparkles className={`w-3.5 h-3.5 ${isDml ? 'text-cyan-600 dark:text-cyan-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
              <span>
                {isDml
                  ? 'Gemini 4 Hydrogen • DML & Limpeza • Entrada por Voz'
                  : 'Gemini 4 Hydrogen • Somente Leitura • Entrada por Voz'}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
              <Bot className={`w-8 h-8 ${isDml ? 'text-cyan-600 dark:text-cyan-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
              <span>
                {isDml ? 'Assistente Inteligente DML & Higiene' : 'Assistente Inteligente de Estoque'}
              </span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
              {isDml
                ? 'Faça perguntas por texto ou por voz sobre o estoque de produtos de limpeza, higiene dos acolhidos, rotinas da lavanderia e asseio predial da Cristolândia (LEM/BA).'
                : 'Faça perguntas por texto ou por voz sobre o estoque da Cristolândia (LEM/BA), consumo por missionário/setor e refeições com rastreabilidade auditada.'}
            </p>
          </div>

          <div className="flex items-center gap-2 self-start md:self-auto">
            <button
              onClick={handleRunSelfTest}
              className="px-4 py-2 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 rounded-2xl text-xs font-bold border border-emerald-200 dark:border-emerald-800 flex items-center gap-2 transition-all cursor-pointer shadow-sm"
              title="Executar bateria de testes e auditoria de integridade do sistema"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Auditoria do Sistema (38 Testes)</span>
            </button>
            <button
              onClick={() => setShowHistory(!showHistory)}
              className="px-4 py-2 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-2xl text-xs font-bold border border-slate-200 dark:border-slate-700 flex items-center gap-2 transition-all cursor-pointer shadow-sm"
              title="Ver histórico de perguntas da sessão"
            >
              <History className="w-4 h-4 text-amber-500" />
              <span>Histórico ({auditLogs.length})</span>
            </button>
          </div>
        </div>
      </div>

      {/* INPUT CARD COM BOTÃO DE VOZ (MICROFONE) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-6 shadow-sm space-y-4">
        {/* BARRA DE GRAVAÇÃO ATIVA OU PROCESSAMENTO COM IA */}
        <AnimatePresence>
          {isRecording && (
            <motion.div
              initial={{ opacity: 0, height: 0, y: -10 }}
              animate={{ opacity: 1, height: 'auto', y: 0 }}
              exit={{ opacity: 0, height: 0, y: -10 }}
              className="p-4 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 overflow-hidden shadow-xs"
            >
              <div className="flex items-center gap-3">
                <span className="relative flex h-3.5 w-3.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-rose-500"></span>
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-bold text-slate-900 dark:text-white">
                      Gravando áudio direto: <span className="font-mono text-emerald-700 dark:text-emerald-400 font-black">{formatTimer(recordingSeconds)}</span>
                    </p>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-200 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 font-bold uppercase">
                      pt-BR
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                    <span>Fale sua pergunta sobre o estoque ou refeições e clique em Concluir</span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={stopVoiceRecording}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer hover:scale-[1.02] active:scale-[0.98]"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Concluir e Transcrever</span>
                </button>
                <button
                  type="button"
                  onClick={cancelVoiceRecording}
                  className="px-3 py-2 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-medium flex items-center gap-1 transition-all cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancelar</span>
                </button>
              </div>
            </motion.div>
          )}

          {isTranscribing && (
            <motion.div
              initial={{ opacity: 0, height: 0, y: -10 }}
              animate={{ opacity: 1, height: 'auto', y: 0 }}
              exit={{ opacity: 0, height: 0, y: -10 }}
              className="p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl flex items-center gap-3 overflow-hidden"
            >
              <Loader2 className="w-5 h-5 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
              <div>
                <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                  Transcrevendo sua fala com Gemini IA...
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  Reconhecendo nomes de produtos, missionários e períodos.
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3">
          <div className="relative flex-1 flex items-center">
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Digite ou fale sua pergunta... (Ex: Quanto de leite o missionário Renê retirou nos últimos 7 dias?)"
              className={`w-full pl-4 pr-14 py-3.5 bg-slate-50 dark:bg-slate-800/80 border rounded-2xl text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all ${
                isRecording ? 'border-rose-400 ring-2 ring-rose-400/20' : 'border-slate-200 dark:border-slate-700'
              }`}
              disabled={isLoading || isTranscribing}
            />

            {/* BOTÃO DE MICROFONE INTEGRADO (TOUCH TARGET >= 44x44px) */}
            <button
              type="button"
              onClick={isRecording ? stopVoiceRecording : startVoiceRecording}
              disabled={isLoading || isTranscribing}
              aria-label={isRecording ? 'Concluir gravação de voz' : 'Falar pergunta por microfone'}
              title={
                isRecording
                  ? 'Clique para concluir a fala e transcrever'
                  : isTranscribing
                  ? 'Transcrevendo áudio com IA...'
                  : 'Falar pergunta por microfone (Gravação direta)'
              }
              className={`absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                isRecording
                  ? 'bg-rose-500 text-white shadow-md shadow-rose-500/30 scale-105 animate-pulse'
                  : isTranscribing
                  ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 cursor-wait'
                  : 'text-slate-500 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 active:scale-95'
              }`}
            >
              {isRecording ? (
                <Square className="w-4 h-4 fill-current" />
              ) : isTranscribing ? (
                <Loader2 className="w-5 h-5 animate-spin text-amber-600 dark:text-amber-400" />
              ) : (
                <Mic className="w-5 h-5 text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300" />
              )}
            </button>
          </div>

          <button
            onClick={() => handleAsk()}
            disabled={isLoading || isTranscribing || !query.trim()}
            className="min-h-[44px] px-6 py-3.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-sm rounded-2xl shadow-sm hover:shadow-md shadow-emerald-600/20 hover:scale-[1.01] active:scale-[0.99] transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer"
          >
            {isLoading ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Calculando...</span>
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                <span>Perguntar</span>
              </>
            )}
          </button>
        </div>

        {/* DICA DE VOZ DISCRETA E INFORMATIVA */}
        <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500 px-1">
          <span className="flex items-center gap-1.5">
            <Radio className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Dica: Clique no 🎙️ microfone e fale normalmente (ex: "Quanto arroz a cozinha consumiu nos últimos 15 dias?")</span>
          </span>
          {query.trim() && (
            <button
              onClick={() => setQuery('')}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
            >
              Limpar texto
            </button>
          )}
        </div>

        {/* QUICK PROMPTS CHIPS */}
        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
            <span>Sugestões de Perguntas Rápidas:</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {quickSuggestions.map((item, idx) => (
              <button
                key={idx}
                onClick={() => handleAsk(item.query)}
                disabled={isLoading}
                className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-600 transition-all cursor-pointer flex items-center gap-1.5"
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* SESSION AUDIT LOGS (COLLAPSIBLE) */}
      <AnimatePresence>
        {showHistory && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-sm overflow-hidden"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
                <History className="w-4 h-4 text-amber-500" />
                <span>Histórico de Consultas da Sessão</span>
              </h3>
              <button
                onClick={() => setShowHistory(false)}
                className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                Fechar
              </button>
            </div>

            {auditLogs.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 italic">Nenhuma consulta realizada nesta sessão ainda.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    onClick={() => handleAsk(log.query)}
                    className="py-2.5 px-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-xl flex items-center justify-between gap-4 cursor-pointer transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                        "{log.query}"
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">{log.summary}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-[10px] text-slate-400 dark:text-slate-500 block">
                        {new Date(log.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400">
                        {log.movementsCount} reg.
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* RESPONSE DISPLAY SECTION */}
      {currentResponse && (
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          {/* MAIN RESPONSE CARD */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
            {/* TOP STATUS BAR */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                {getConfidenceBadge(currentResponse.confidence)}
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {currentResponse.confidenceReason}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>100% Somente Leitura (Auditado)</span>
                </span>
              </div>
            </div>

            {/* QUERY TITLE */}
            <div>
              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">
                Pergunta Analisada:
              </p>
              <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white mt-1">
                "{currentResponse.query}"
              </h2>
            </div>

            {/* STALE CONTEXT WARNING (HTTP 409) */}
            {currentResponse.staleContext && (
              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-900 dark:text-amber-200">
                <div className="flex items-start sm:items-center gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5 sm:mt-0" />
                  <div>
                    <p className="text-sm font-bold">Atenção: Os dados do estoque no navegador estão desatualizados</p>
                    <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">O servidor identificou divergência em relação aos registros oficiais consolidados no Firestore.</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-3.5 py-2 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-xl shadow-xs transition-colors whitespace-nowrap flex items-center gap-1.5 self-end sm:self-auto cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Recarregar e Atualizar</span>
                </button>
              </div>
            )}

            {/* BENTO KPI METRICS */}
            {currentResponse.metrics && currentResponse.metrics.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
                {currentResponse.metrics.map((metric, idx) => (
                  <div
                    key={idx}
                    className="bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                        {metric.label}
                      </span>
                      {metric.badge && (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                          {metric.badge}
                        </span>
                      )}
                    </div>
                    <p className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
                      {metric.value}
                      {metric.unit && (
                        <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">
                          {metric.unit}
                        </span>
                      )}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* EXECUTIVE SUMMARY BOX */}
            <div className="p-5 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-2">
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-emerald-900 dark:text-emerald-300">
                <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>Resumo da Análise:</span>
              </div>
              <p className="text-sm sm:text-base font-semibold text-slate-800 dark:text-slate-200 leading-relaxed">
                {renderFormattedText(currentResponse.summary)}
              </p>
            </div>

            {/* DETAILED EXPLANATION */}
            <div className="space-y-3">
              <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Detalhamento Técnico & Explicação</span>
              </h3>

              <div className="prose prose-sm max-w-none text-slate-700 dark:text-slate-300 leading-relaxed space-y-3">
                {currentResponse.detailedAnalysis.split('\n\n').map((paragraph, pIdx) => {
                  const trimmed = paragraph.trim();
                  if (!trimmed) return null;

                  if (trimmed.startsWith('### ')) {
                    return (
                      <h4 key={pIdx} className="text-base font-bold text-slate-900 dark:text-white mt-4 mb-2 flex items-center gap-1.5">
                        {renderFormattedText(trimmed.replace('### ', ''))}
                      </h4>
                    );
                  }
                  if (trimmed.startsWith('#### ')) {
                    return (
                      <h5 key={pIdx} className="text-sm font-bold text-slate-800 dark:text-slate-200 mt-3 mb-1">
                        {renderFormattedText(trimmed.replace('#### ', ''))}
                      </h5>
                    );
                  }
                  if (trimmed.startsWith('|')) {
                    // Tabela Markdown
                    const rows = trimmed.split('\n').filter((r) => !r.includes(':---') && r.trim().startsWith('|'));
                    const headers = rows[0]?.split('|').map((h) => h.trim()).filter(Boolean) || [];
                    const bodyRows = rows.slice(1).map((r) => r.split('|').map((c) => c.trim()).filter(Boolean));

                    return (
                      <div key={pIdx} className="overflow-x-auto my-3">
                        <table className="w-full text-left text-xs border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
                          <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                            <tr>
                              {headers.map((h, hIdx) => (
                                <th key={hIdx} className="p-2.5 border-b border-slate-200 dark:border-slate-700">
                                  {renderFormattedText(h)}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                            {bodyRows.map((row, rIdx) => (
                              <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors">
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="p-2.5 text-slate-700 dark:text-slate-300">
                                    {renderFormattedText(cell)}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  }

                  // Linhas com tópicos / bullets (• ou -)
                  const lines = trimmed.split('\n').filter((l) => l.trim().length > 0);
                  if (lines.length > 1 || lines.some((l) => l.trim().startsWith('•') || l.trim().startsWith('-'))) {
                    return (
                      <div key={pIdx} className="my-2 space-y-1.5">
                        {lines.map((line, lIdx) => {
                          const isBullet = line.trim().startsWith('•') || line.trim().startsWith('-');
                          const cleanLine = isBullet ? line.trim().replace(/^[•\-]\s*/, '') : line;
                          return (
                            <div key={lIdx} className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed flex items-start gap-2">
                              {isBullet && (
                                <span className="text-emerald-600 dark:text-emerald-400 font-bold select-none mt-0.5">•</span>
                              )}
                              <span className="flex-1">{renderFormattedText(cleanLine)}</span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  }

                  return (
                    <p key={pIdx} className="my-1.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      {renderFormattedText(trimmed)}
                    </p>
                  );
                })}
              </div>
            </div>

            {/* BASE DE CÁLCULO E RASTREABILIDADE (EXPANDÍVEL) */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
              <button
                onClick={() => setShowCalculationBase(!showCalculationBase)}
                className="w-full p-4 bg-slate-50 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Scale className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                    Base de Cálculo & Rastreabilidade dos Lançamentos ({currentResponse.calculationBase.movementsCount} registros)
                  </span>
                </div>
                {showCalculationBase ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
              </button>

              {showCalculationBase && (
                <div className="p-4 sm:p-5 space-y-4 text-xs bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 rounded-xl">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Período Auditado:</span>
                      <p className="font-bold text-slate-800 dark:text-slate-200">{currentResponse.calculationBase.periodAnalyzed}</p>
                    </div>
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 rounded-xl">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Lançamentos Considerados:</span>
                      <p className="font-bold text-slate-800 dark:text-slate-200">{currentResponse.calculationBase.movementsCount} movimentações</p>
                    </div>
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 rounded-xl">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Total Calculado:</span>
                      <p className="font-bold text-emerald-700 dark:text-emerald-400">
                        {currentResponse.calculationBase.totalQuantity} {currentResponse.calculationBase.unit || ''}
                      </p>
                    </div>
                  </div>

                  {currentResponse.calculationBase.filtersUsed && (
                    <div className="space-y-1">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Filtros Aplicados na Consulta:</span>
                      <div className="flex flex-wrap gap-1.5">
                        {currentResponse.calculationBase.filtersUsed.map((filter, fIdx) => (
                          <span
                            key={fIdx}
                            className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                          >
                            {filter}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* TABELA DE MOVIMENTAÇÕES INCLUÍDAS */}
                  {currentResponse.calculationBase.movementsSummary && currentResponse.calculationBase.movementsSummary.length > 0 && (
                    <div className="space-y-2 mt-4">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Rastreio Cronológico de Registros:</span>
                      <div className="overflow-x-auto max-h-60 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 sticky top-0">
                            <tr>
                              <th className="p-2">Data/Hora</th>
                              <th className="p-2">Produto</th>
                              <th className="p-2">Quantidade</th>
                              <th className="p-2">Responsável</th>
                              <th className="p-2">Setor</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                            {currentResponse.calculationBase.movementsSummary.map((mov, mIdx) => (
                              <tr key={mIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                <td className="p-2 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                  {mov.date} {mov.time || ''}
                                </td>
                                <td className="p-2 font-bold text-slate-800 dark:text-slate-200">
                                  {mov.productName}
                                </td>
                                <td className="p-2 font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                  {mov.quantity} {mov.unit}
                                </td>
                                <td className="p-2 text-slate-600 dark:text-slate-400">
                                  {mov.responsible || '-'}
                                </td>
                                <td className="p-2 text-slate-600 dark:text-slate-400">
                                  {mov.sector || '-'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* INSIGHTS */}
            {currentResponse.insights && currentResponse.insights.length > 0 && (
              <div className="space-y-2 p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl">
                <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span>Conclusões & Insights:</span>
                </div>
                <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
                  {currentResponse.insights.map((insight, iIdx) => (
                    <li key={iIdx} className="flex items-start gap-2">
                      <span className="text-amber-500 font-bold">•</span>
                      <span>{insight}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* SUGGESTED FOLLOW-UPS */}
            {currentResponse.suggestedFollowUps && currentResponse.suggestedFollowUps.length > 0 && (
              <div className="space-y-2 pt-2">
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  Perguntas Sugeridas a Seguir:
                </span>
                <div className="flex flex-wrap gap-2">
                  {currentResponse.suggestedFollowUps.map((suggested, sIdx) => (
                    <button
                      key={sIdx}
                      onClick={() => handleAsk(suggested)}
                      className="px-3.5 py-2 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>{suggested}</span>
                      <ArrowRight className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* ACTIONS FOOTER */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopyResponse}
                  className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 flex items-center gap-2 transition-all cursor-pointer shadow-sm"
                >
                  {copied ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  <span>{copied ? 'Copiado!' : 'Copiar Resposta'}</span>
                </button>

                <button
                  onClick={handleExportPDF}
                  className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 flex items-center gap-2 transition-all cursor-pointer shadow-sm"
                >
                  <FileText className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                  <span>Exportar PDF</span>
                </button>

                <button
                  onClick={() => window.print()}
                  className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 flex items-center gap-2 transition-all cursor-pointer shadow-sm"
                >
                  <Printer className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>Imprimir</span>
                </button>
              </div>

              <button
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-emerald-200 dark:border-emerald-800"
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Nova Pergunta</span>
              </button>
            </div>
          </div>
          <div ref={responseEndRef} />
        </motion.div>
      )}
      {/* MODAL DE AUDITORIA E TESTES DO SISTEMA */}
      <AnimatePresence>
        {showSelfTestModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-800/80">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 rounded-2xl">
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      Bateria de Testes Automatizados & Auditoria do Sistema
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Validação matemática, regras de negócio e integridade de consultas
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowSelfTestModal(false)}
                  className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-all cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-4 flex-1">
                {isRunningSelfTest ? (
                  <div className="py-12 flex flex-col items-center justify-center space-y-3">
                    <Loader2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400 animate-spin" />
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-300">Executando suíte de testes do motor do estoque...</p>
                    <p className="text-xs text-slate-400 dark:text-slate-500">Verificando 38 regras críticas, incluindo datas, setores e missionários.</p>
                  </div>
                ) : selfTestResults ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-3">
                      <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-2xl text-center">
                        <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wider block">Testes Aprovados</span>
                        <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1 block">{selfTestResults.passed}</span>
                      </div>
                      <div className={`p-3 rounded-2xl text-center border ${selfTestResults.failed > 0 ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'}`}>
                        <span className="text-[11px] font-bold uppercase tracking-wider block">Falhas Encontradas</span>
                        <span className="text-2xl font-black mt-1 block">{selfTestResults.failed}</span>
                      </div>
                      <div className="p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-2xl text-center">
                        <span className="text-[11px] font-bold text-blue-800 dark:text-blue-300 uppercase tracking-wider block">Status Geral</span>
                        <span className="text-xs font-black text-blue-700 dark:text-blue-300 mt-2 block">
                          {selfTestResults.failed === 0 ? '✅ 100% ÍNTEGRO' : '⚠️ AJUSTE NECESSÁRIO'}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2">
                      <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                        Detalhamento dos Testes Executados:
                      </h4>
                      <div className="max-h-72 overflow-y-auto space-y-1.5 p-3 bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 rounded-2xl font-mono text-xs text-slate-700 dark:text-slate-300">
                        {selfTestResults.results.map((res, i) => (
                          <div
                            key={i}
                            className={`p-2 rounded-lg border ${
                              res.includes('PASSOU')
                                ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                                : 'bg-rose-100 dark:bg-rose-950/80 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200 font-bold'
                            }`}
                          >
                            {res}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between">
                <button
                  onClick={handleRunSelfTest}
                  disabled={isRunningSelfTest}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRunningSelfTest ? 'animate-spin' : ''}`} />
                  <span>Re-executar Todos os Testes</span>
                </button>
                <button
                  onClick={() => setShowSelfTestModal(false)}
                  className="px-4 py-2 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

