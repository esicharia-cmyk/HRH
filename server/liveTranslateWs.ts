import type { Server as HttpServer } from 'node:http';
import { LiveServerMessage, Modality, type LiveConnectConfig } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { loadUserWithPermissions, verifyToken } from './auth.ts';
import { isGeminiConfigured, liveAi } from './geminiClient.ts';

const HOSPITAL_GLOSSARY_GUIDANCE =
  'Translate accurately preserving hospital medical equipment names, biomedical repair terms, asset serial numbers, and gate pass terminology.';

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachLiveTranslateWebSocket(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/api/live-translate') {
        return; // Allow Vite HMR or other upgrade handlers to pass through
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs, req) => {
    let closed = false;
    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
      session = null;
    };

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);

    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const token = url.searchParams.get('token') || '';
      const targetLanguageCode = (url.searchParams.get('targetLang') || 'hi').trim();
      const voiceName = (url.searchParams.get('voiceName') || '').trim();
      const echoTargetLanguage = url.searchParams.get('echoTargetLanguage') === 'true';
      const useGlossary = url.searchParams.get('glossary') !== 'false';

      const tokenPayload = token ? verifyToken(token) : null;
      if (!tokenPayload) {
        safeSend(clientWs, { error: 'Authentication required for live translation.' });
        clientWs.close(4001, 'Unauthorized');
        return;
      }

      const authUser = await loadUserWithPermissions(tokenPayload.userId);
      if (!authUser) {
        safeSend(clientWs, { error: 'User session is inactive or expired.' });
        clientWs.close(4001, 'Unauthorized');
        return;
      }

      if (!isGeminiConfigured()) {
        safeSend(clientWs, {
          error: 'Gemini API key is not configured on the server. Please set GEMINI_API_KEY in Settings > Secrets.',
        });
        clientWs.close(4002, 'Gemini API key missing');
        return;
      }

      const config: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        translationConfig: {
          targetLanguageCode,
          echoTargetLanguage,
        },
      };

      if (voiceName) {
        config.speechConfig = {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        };
      }

      if (useGlossary) {
        config.systemInstruction = HOSPITAL_GLOSSARY_GUIDANCE;
      }

      session = await liveAi.live.connect({
        model: 'gemini-4-live-translate',
        config,
        callbacks: {
          onopen: () => {
            safeSend(clientWs, { ready: true, targetLanguageCode, voiceName: voiceName || 'auto' });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (!content) return;

            if (content.inputTranscription?.text) {
              safeSend(clientWs, { inputTranscript: content.inputTranscription.text });
            }
            if (content.outputTranscription?.text) {
              safeSend(clientWs, { outputTranscript: content.outputTranscription.text });
            }
            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSend(clientWs, { audio: part.inlineData.data });
              }
            }
            if (content.interrupted) {
              safeSend(clientWs, { interrupted: true });
            }
            if (content.turnComplete) {
              safeSend(clientWs, { turnComplete: true });
            }
          },
          onerror: (err) => {
            const errMsg = err instanceof Error ? err.message : 'Live translation session error.';
            safeSend(clientWs, { error: errMsg });
          },
          onclose: () => {
            if (!closed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, 'Gemini session closed');
            }
          },
        },
      });

      if (closed) {
        cleanup();
        return;
      }

      clientWs.on('message', (raw) => {
        if (closed || !session) return;
        try {
          const msg = JSON.parse(raw.toString()) as { audio?: string; type?: string };
          if (msg.type === 'stop') {
            cleanup();
            clientWs.close(1000, 'Stopped');
            return;
          }
          if (msg.audio) {
            session.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
            });
          }
        } catch {
          // Ignore malformed WS frames
        }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start live translation session.';
      safeSend(clientWs, { error: message });
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, 'Bridge initialization error');
      }
    }
  });

  return wss;
}
