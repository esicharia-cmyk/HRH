import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Languages,
  Loader2,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Send,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, getAuthToken } from '../lib/api';

interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
}

const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી' },
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'or', name: 'Odia', nativeName: 'ଓଡ଼ିଆ' },
  { code: 'as', name: 'Assamese', nativeName: 'অসমীয়া' },
  { code: 'ne', name: 'Nepali', nativeName: 'नेपाली' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' },
  { code: 'fr', name: 'French', nativeName: 'Français' },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية' },
  { code: 'zh', name: 'Chinese (Mandarin)', nativeName: '中文' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語' },
  { code: 'ko', name: 'Korean', nativeName: '한국어' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский' },
  { code: 'it', name: 'Italian', nativeName: 'Italiano' },
  { code: 'nl', name: 'Dutch', nativeName: 'Nederlands' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Tiếng Việt' },
  { code: 'th', name: 'Thai', nativeName: 'ไทย' },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia' },
  { code: 'ms', name: 'Malay', nativeName: 'Bahasa Melayu' },
  { code: 'fil', name: 'Filipino', nativeName: 'Filipino' },
  { code: 'pl', name: 'Polish', nativeName: 'Polski' },
  { code: 'uk', name: 'Ukrainian', nativeName: 'Українська' },
  { code: 'el', name: 'Greek', nativeName: 'Ελληνικά' },
  { code: 'he', name: 'Hebrew', nativeName: 'עברית' },
  { code: 'fa', name: 'Persian', nativeName: 'فارسی' },
  { code: 'sw', name: 'Swahili', nativeName: 'Kiswahili' },
  { code: 'sv', name: 'Swedish', nativeName: 'Svenska' },
  { code: 'no', name: 'Norwegian', nativeName: 'Norsk' },
  { code: 'da', name: 'Danish', nativeName: 'Dansk' },
  { code: 'fi', name: 'Finnish', nativeName: 'Suomi' },
  { code: 'cs', name: 'Czech', nativeName: 'Čeština' },
  { code: 'ro', name: 'Romanian', nativeName: 'Română' },
  { code: 'hu', name: 'Hungarian', nativeName: 'Magyar' },
  { code: 'bg', name: 'Bulgarian', nativeName: 'Български' },
  { code: 'hr', name: 'Croatian', nativeName: 'Hrvatski' },
  { code: 'sk', name: 'Slovak', nativeName: 'Slovenčina' },
  { code: 'sl', name: 'Slovenian', nativeName: 'Slovenščina' },
  { code: 'sr', name: 'Serbian', nativeName: 'Српски' },
  { code: 'ca', name: 'Catalan', nativeName: 'Català' },
  { code: 'af', name: 'Afrikaans', nativeName: 'Afrikaans' },
  { code: 'am', name: 'Amharic', nativeName: 'አማርኛ' },
  { code: 'az', name: 'Azerbaijani', nativeName: 'Azərbaycan' },
  { code: 'be', name: 'Belarusian', nativeName: 'Беларуская' },
  { code: 'bs', name: 'Bosnian', nativeName: 'Bosanski' },
  { code: 'cy', name: 'Welsh', nativeName: 'Cymraeg' },
  { code: 'et', name: 'Estonian', nativeName: 'Eesti' },
  { code: 'eu', name: 'Basque', nativeName: 'Euskara' },
  { code: 'gl', name: 'Galician', nativeName: 'Galego' },
  { code: 'hy', name: 'Armenian', nativeName: 'Հայերեն' },
  { code: 'is', name: 'Icelandic', nativeName: 'Íslenska' },
  { code: 'ka', name: 'Georgian', nativeName: 'ქართული' },
  { code: 'kk', name: 'Kazakh', nativeName: 'Қазақша' },
  { code: 'km', name: 'Khmer', nativeName: 'ខ្មែរ' },
  { code: 'lo', name: 'Lao', nativeName: 'ລາວ' },
  { code: 'lt', name: 'Lithuanian', nativeName: 'Lietuvių' },
  { code: 'lv', name: 'Latvian', nativeName: 'Latviešu' },
  { code: 'mk', name: 'Macedonian', nativeName: 'Македонски' },
  { code: 'mn', name: 'Mongolian', nativeName: 'Монгол' },
  { code: 'my', name: 'Burmese', nativeName: 'မြန်မာ' },
  { code: 'si', name: 'Sinhala', nativeName: 'සිංහල' },
  { code: 'sq', name: 'Albanian', nativeName: 'Shqip' },
  { code: 'uz', name: 'Uzbek', nativeName: 'Oʻzbek' },
];

const QUICK_HOSPITAL_PHRASES = [
  'Please wait at Security Gate 1 while we verify the Outward Gate Pass and equipment serial number.',
  'Only 2 units were accepted in good condition; 1 unit was rejected due to calibration failure.',
  'Please deliver the repaired Biomedical monitor with the signed service challan and warranty certificate.',
  'Which department is this medical equipment being transferred to?',
];

interface VoiceOption {
  id: string;
  display_name: string;
  gender?: string;
  description?: string;
}

interface TranscriptTurn {
  id: string;
  timestamp: string;
  inputText: string;
  outputText: string;
  targetLangName: string;
}

interface CapabilitiesResponse {
  configured: boolean;
  liveTranslateSupported: boolean;
  textTranslateSupported: boolean;
  runtime: 'vercel' | 'node';
}

function float32ToPcm16Base64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export function LiveTranslateView() {
  const { notify } = useAuth();

  // Capabilities & voices
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [loadingCaps, setLoadingCaps] = useState(true);

  // Settings
  const [targetLang, setTargetLang] = useState('hi');
  const [voiceName, setVoiceName] = useState(''); // '' = mirror speaker voice
  const [echoTargetLanguage, setEchoTargetLanguage] = useState(false);
  const [hospitalGlossary, setHospitalGlossary] = useState(true);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [micMuted, setMicMuted] = useState(false);

  // Live session UI state
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);

  // Companion written phrase translator (works in both Node & Vercel serverless)
  const [phraseInput, setPhraseInput] = useState('');
  const [phraseOutput, setPhraseOutput] = useState('');
  const [translatingText, setTranslatingText] = useState(false);

  // Refs for audio callbacks and WebSocket lifecycle (prevents stale closures)
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isReadyRef = useRef<boolean>(false);
  const micMutedRef = useRef<boolean>(false);
  const speakerMutedRef = useRef<boolean>(false);
  const activeTurnIdRef = useRef<string | null>(null);
  const targetLangRef = useRef<string>(targetLang);

  const selectedLangObj = useMemo(
    () => SUPPORTED_LANGUAGES.find((l) => l.code === targetLang) || SUPPORTED_LANGUAGES[0],
    [targetLang]
  );

  useEffect(() => {
    micMutedRef.current = micMuted;
  }, [micMuted]);

  useEffect(() => {
    speakerMutedRef.current = speakerMuted;
    if (speakerMuted) {
      clearPlaybackQueue();
    }
  }, [speakerMuted]);

  useEffect(() => {
    targetLangRef.current = targetLang;
  }, [targetLang]);

  async function loadAiMetadata() {
    setLoadingCaps(true);
    try {
      const [capRes, voiceRes] = await Promise.all([
        apiRequest<CapabilitiesResponse>('/api/ai/capabilities'),
        apiRequest<{ voices: VoiceOption[] }>('/api/ai/voices'),
      ]);
      setCapabilities(capRes);
      setVoices(voiceRes.voices || []);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Unable to check AI translation status.');
    } finally {
      setLoadingCaps(false);
    }
  }

  useEffect(() => {
    loadAiMetadata();
    return () => {
      stopSession();
    };
  }, []);

  function clearPlaybackQueue() {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }

  function playPcm24kChunk(base64Pcm: string) {
    if (speakerMutedRef.current) return;
    const outputCtx = outputCtxRef.current;
    if (!outputCtx) return;

    const float32 = pcm16Base64ToFloat32(base64Pcm);
    if (float32.length === 0) return;

    const audioBuffer = outputCtx.createBuffer(1, float32.length, 24000);
    audioBuffer.getChannelData(0).set(float32);

    const source = outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(outputCtx.destination);

    const now = outputCtx.currentTime;
    const startTime = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startTime);
    nextStartTimeRef.current = startTime + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
    };
  }

  function appendTranscript(kind: 'input' | 'output', textDelta: string) {
    const clean = textDelta;
    if (!clean) return;
    const langObj = SUPPORTED_LANGUAGES.find((l) => l.code === targetLangRef.current);
    const langLabel = langObj ? `${langObj.name}` : targetLangRef.current.toUpperCase();

    setTurns((prev) => {
      const currentId = activeTurnIdRef.current;
      if (currentId) {
        const idx = prev.findIndex((t) => t.id === currentId);
        if (idx !== -1) {
          const updated = [...prev];
          const existing = updated[idx];
          updated[idx] = {
            ...existing,
            inputText: kind === 'input' ? existing.inputText + clean : existing.inputText,
            outputText: kind === 'output' ? existing.outputText + clean : existing.outputText,
          };
          return updated;
        }
      }

      const newId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      activeTurnIdRef.current = newId;
      const nowTime = new Date().toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      return [
        {
          id: newId,
          timestamp: nowTime,
          inputText: kind === 'input' ? clean : '',
          outputText: kind === 'output' ? clean : '',
          targetLangName: langLabel,
        },
        ...prev,
      ];
    });
  }

  function stopSession() {
    isReadyRef.current = false;
    activeTurnIdRef.current = null;
    setMicLevel(0);

    clearPlaybackQueue();

    if (processorRef.current) {
      try {
        processorRef.current.onaudioprocess = null;
        processorRef.current.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      processorRef.current = null;
    }

    if (gainRef.current) {
      try {
        gainRef.current.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      gainRef.current = null;
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close();
      } catch {
        // Ignore cleanup errors
      }
      wsRef.current = null;
    }

    setStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
  }

  async function startSession() {
    if (status === 'connecting' || status === 'live') return;
    setErrorMsg(null);
    setStatus('connecting');

    const token = getAuthToken();
    if (!token) {
      setStatus('error');
      setErrorMsg('Please sign in again to start a live translation session.');
      return;
    }

    try {
      // 16kHz input for mic capture, 24kHz output for Gemini Live playback
      const inputAudioCtx = new AudioContext({ sampleRate: 16000 });
      const outputAudioCtx = new AudioContext({ sampleRate: 24000 });
      await inputAudioCtx.resume();
      await outputAudioCtx.resume();
      inputCtxRef.current = inputAudioCtx;
      outputCtxRef.current = outputAudioCtx;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const source = inputAudioCtx.createMediaStreamSource(stream);
      const processor = inputAudioCtx.createScriptProcessor(4096, 1, 1);
      const silentGain = inputAudioCtx.createGain();
      silentGain.gain.value = 0;

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputAudioCtx.destination);

      processorRef.current = processor;
      gainRef.current = silentGain;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({
        token,
        targetLang,
        echoTargetLanguage: String(echoTargetLanguage),
        glossary: String(hospitalGlossary),
      });
      if (voiceName) {
        params.set('voiceName', voiceName);
      }

      const ws = new WebSocket(`${proto}//${window.location.host}/api/live-translate?${params.toString()}`);
      wsRef.current = ws;

      processor.onaudioprocess = (e) => {
        const channel = e.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < channel.length; i++) {
          sumSq += channel[i] * channel[i];
        }
        const rms = Math.sqrt(sumSq / channel.length);
        setMicLevel(micMutedRef.current ? 0 : Math.min(100, Math.round(rms * 420)));

        if (!isReadyRef.current || micMutedRef.current) return;
        const socket = wsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;

        const base64 = float32ToPcm16Base64(channel);
        socket.send(JSON.stringify({ audio: base64 }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            ready?: boolean;
            audio?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            interrupted?: boolean;
            turnComplete?: boolean;
            error?: string;
          };

          if (msg.error) {
            setErrorMsg(msg.error);
            setStatus('error');
            notify('error', msg.error);
            stopSession();
            return;
          }

          if (msg.ready) {
            isReadyRef.current = true;
            setStatus('live');
            return;
          }

          if (msg.inputTranscript) {
            appendTranscript('input', msg.inputTranscript);
          }

          if (msg.outputTranscript) {
            appendTranscript('output', msg.outputTranscript);
          }

          if (msg.audio) {
            playPcm24kChunk(msg.audio);
          }

          if (msg.interrupted) {
            clearPlaybackQueue();
            activeTurnIdRef.current = null;
          }

          if (msg.turnComplete) {
            activeTurnIdRef.current = null;
          }
        } catch {
          // Ignore invalid JSON frames
        }
      };

      ws.onerror = () => {
        const fallbackNote =
          capabilities?.runtime === 'vercel'
            ? 'Real-time WebSocket voice streaming requires a persistent Node.js server (serverless Vercel functions do not host WebSockets). Use the Written Phrase Translator below on Vercel, or run via Node/Cloud Run for live voice.'
            : 'Unable to connect to the live speech translation WebSocket bridge.';
        setErrorMsg(fallbackNote);
        setStatus('error');
        stopSession();
      };

      ws.onclose = (ev) => {
        if (ev.code !== 1000 && status !== 'idle') {
          setErrorMsg((prev) => prev || ev.reason || 'Live translation connection closed.');
        }
        isReadyRef.current = false;
        if (wsRef.current === ws) {
          stopSession();
        }
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Microphone permission or audio initialization failed.';
      setErrorMsg(msg);
      setStatus('error');
      notify('error', msg);
      stopSession();
    }
  }

  async function handleTranslateText(e?: React.FormEvent) {
    e?.preventDefault();
    if (!phraseInput.trim() || translatingText) return;
    setTranslatingText(true);
    try {
      const res = await apiRequest<{ translatedText: string }>('/api/ai/translate-text', {
        method: 'POST',
        body: JSON.stringify({
          text: phraseInput.trim(),
          targetLanguageName: selectedLangObj.name,
          targetLanguageCode: selectedLangObj.code,
          hospitalGlossary,
        }),
      });
      setPhraseOutput(res.translatedText);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Text translation failed.');
    } finally {
      setTranslatingText(false);
    }
  }

  function copyText(text: string) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(
      () => notify('success', 'Copied translation to clipboard.'),
      () => notify('error', 'Failed to copy text.')
    );
  }

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342] flex items-center gap-2">
            <Languages className="w-5 h-5 text-[#0D9488]" />
            Hospital Live Speech &amp; Desk Translator
          </h2>
          <p className="text-xs text-slate-500">
            Real-time speech-to-speech interpretation across 70+ languages for Security Gate, Vendor Dispatch, Biomedical &amp; Help Desk teams.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAiMetadata}
          disabled={loadingCaps}
          className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-[#0F2342] bg-white border border-slate-200 rounded-lg inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingCaps ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {capabilities && !capabilities.configured && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900">
          AI translation is waiting for the server <code className="font-mono font-semibold">GEMINI_API_KEY</code> secret. Configure it in your hosting environment or AI Studio Secrets panel.
        </div>
      )}

      {capabilities?.runtime === 'vercel' && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-700">
          Running on Vercel serverless: all existing HAM-GPMS workflows and the <strong>Written Phrase Translator</strong> below operate normally. Real-time WebSocket voice streaming runs on the Node/Cloud Run deployment.
        </div>
      )}

      {/* LIVE SPEECH-TO-SPEECH INTERPRETER CARD */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                status === 'live'
                  ? 'bg-[#16A34A] animate-pulse'
                  : status === 'connecting'
                    ? 'bg-[#D97706] animate-pulse'
                    : status === 'error'
                      ? 'bg-[#DC2626]'
                      : 'bg-slate-300'
              }`}
            />
            <span className="text-sm font-bold text-[#0F2342]">
              {status === 'live'
                ? `Live Interpreting → ${selectedLangObj.name} (${selectedLangObj.nativeName})`
                : status === 'connecting'
                  ? 'Connecting Live Voice Bridge...'
                  : status === 'error'
                    ? 'Session Interrupted'
                    : 'Real-Time Speech-to-Speech Interpreter'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {status === 'live' && (
              <>
                <button
                  type="button"
                  onClick={() => setMicMuted((m) => !m)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border inline-flex items-center gap-1.5 ${
                    micMuted
                      ? 'bg-red-50 border-red-200 text-[#DC2626]'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5 text-[#0D9488]" />}
                  {micMuted ? 'Mic Muted' : 'Mute Mic'}
                </button>
                <button
                  type="button"
                  onClick={() => setSpeakerMuted((m) => !m)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border inline-flex items-center gap-1.5 ${
                    speakerMuted
                      ? 'bg-amber-50 border-amber-200 text-[#D97706]'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {speakerMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5 text-[#0D9488]" />}
                  {speakerMuted ? 'Audio Muted' : 'Speaker On'}
                </button>
              </>
            )}

            {status === 'idle' || status === 'error' ? (
              <button
                type="button"
                onClick={startSession}
                disabled={capabilities !== null && !capabilities.liveTranslateSupported}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] disabled:opacity-50 rounded-lg inline-flex items-center gap-2"
              >
                <Mic className="w-4 h-4" />
                Start Live Interpreter
              </button>
            ) : (
              <button
                type="button"
                onClick={stopSession}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg inline-flex items-center gap-2"
              >
                {status === 'connecting' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radio className="w-4 h-4" />}
                Stop Session
              </button>
            )}
          </div>
        </div>

        {/* Translation Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Target Output Language *</label>
            <select
              value={targetLang}
              disabled={status === 'live' || status === 'connecting'}
              onChange={(e) => setTargetLang(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name} — {lang.nativeName} ({lang.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Interpreter Voice</label>
            <select
              value={voiceName}
              disabled={status === 'live' || status === 'connecting'}
              onChange={(e) => setVoiceName(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              <option value="">Mirror Speaker Voice (Auto Default)</option>
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.display_name} {v.gender ? `(${v.gender})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-center gap-2 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-slate-700">
              <input
                type="checkbox"
                checked={hospitalGlossary}
                disabled={status === 'live' || status === 'connecting'}
                onChange={(e) => setHospitalGlossary(e.target.checked)}
                className="rounded border-slate-300 text-[#0D9488]"
              />
              <span>Preserve Hospital &amp; Biomedical Terms</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-slate-700">
              <input
                type="checkbox"
                checked={echoTargetLanguage}
                disabled={status === 'live' || status === 'connecting'}
                onChange={(e) => setEchoTargetLanguage(e.target.checked)}
                className="rounded border-slate-300 text-[#0D9488]"
              />
              <span>Echo Speech Already in Target Language</span>
            </label>
          </div>
        </div>

        {/* Live Microphone Activity Bar */}
        {status === 'live' && (
          <div className="bg-[#F4F6F9] border border-slate-200 rounded-lg px-4 py-2.5 flex items-center gap-3 text-xs">
            <Mic className={`w-4 h-4 shrink-0 ${micMuted ? 'text-slate-400' : 'text-[#0D9488]'}`} />
            <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#0D9488] transition-all duration-75"
                style={{ width: `${micLevel}%` }}
              />
            </div>
            <span className="font-mono text-[11px] text-slate-600 tabular-nums shrink-0">
              16kHz PCM In · 24kHz PCM Out
            </span>
          </div>
        )}

        {errorMsg && (
          <div className="bg-red-50 border border-red-200 text-[#DC2626] rounded-lg px-3.5 py-2.5 text-xs">
            {errorMsg}
          </div>
        )}

        {/* Dual Live Transcription Feed */}
        <div className="border-t border-slate-100 pt-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Live Conversation Transcripts ({turns.length})
            </h3>
            {turns.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTurns([]);
                  activeTurnIdRef.current = null;
                }}
                className="text-xs text-slate-500 hover:text-[#DC2626] inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" /> Clear Log
              </button>
            )}
          </div>

          {turns.length === 0 ? (
            <div className="bg-[#F4F6F9] border border-dashed border-slate-300 rounded-lg p-6 text-center text-xs text-slate-500">
              Click <strong>Start Live Interpreter</strong> and speak into your microphone. Spoken audio and translated speech transcripts will appear here in real time.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
              {turns.map((turn) => (
                <div key={turn.id} className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-[#F4F6F9] border border-slate-200 rounded-lg p-3 text-xs">
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                      <span className="font-semibold text-slate-600">Spoken Input</span>
                      <span className="font-mono tabular-nums">{turn.timestamp}</span>
                    </div>
                    <p className="text-[#0F2342] leading-relaxed">
                      {turn.inputText || <span className="italic text-slate-400">Listening...</span>}
                    </p>
                  </div>
                  <div className="md:border-l md:border-slate-200 md:pl-3">
                    <div className="flex items-center justify-between text-[11px] text-[#0D9488] mb-1">
                      <span className="font-semibold">Translated ({turn.targetLangName})</span>
                      {turn.outputText && (
                        <button
                          type="button"
                          onClick={() => copyText(turn.outputText)}
                          className="text-slate-400 hover:text-[#0F2342]"
                          title="Copy translation"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="text-[#0F2342] font-medium leading-relaxed">
                      {turn.outputText || <span className="italic text-slate-400">Translating...</span>}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* COMPANION WRITTEN GATE PASS & DESK PHRASE TRANSLATOR */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#0F2342]">
              Written Gate Pass &amp; Notice Translator
            </h3>
            <p className="text-xs text-slate-500">
              Translate gate pass remarks, vendor instructions, or reception messages into {selectedLangObj.name}.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_HOSPITAL_PHRASES.map((phrase, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setPhraseInput(phrase)}
              className="text-[11px] px-2.5 py-1 bg-[#F4F6F9] hover:bg-slate-200/70 border border-slate-200 rounded-md text-slate-700 text-left"
            >
              {phrase.length > 58 ? `${phrase.slice(0, 58)}...` : phrase}
            </button>
          ))}
        </div>

        <form onSubmit={handleTranslateText} className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-2">
            <label className="block font-semibold text-slate-700">Source Message</label>
            <textarea
              rows={4}
              value={phraseInput}
              onChange={(e) => setPhraseInput(e.target.value)}
              placeholder="Type gate pass note, repair update, or desk instruction..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={translatingText || !phraseInput.trim()}
                className="px-4 py-2 bg-[#0F2342] hover:bg-[#19345E] disabled:opacity-50 text-white font-semibold rounded-lg inline-flex items-center gap-1.5"
              >
                {translatingText ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Translate to {selectedLangObj.name}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block font-semibold text-slate-700">
                Translated Output ({selectedLangObj.name})
              </label>
              {phraseOutput && (
                <button
                  type="button"
                  onClick={() => copyText(phraseOutput)}
                  className="text-xs text-[#0D9488] hover:underline inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" /> Copy
                </button>
              )}
            </div>
            <div className="w-full min-h-[104px] px-3 py-2 bg-[#F4F6F9] border border-slate-200 rounded-lg text-[#0F2342] whitespace-pre-wrap leading-relaxed">
              {phraseOutput || <span className="text-slate-400">Translation will appear here...</span>}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
