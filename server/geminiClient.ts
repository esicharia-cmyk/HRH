import { GoogleGenAI } from '@google/genai';

const configuredKey = process.env.GEMINI_API_KEY?.trim();

export function isGeminiConfigured(): boolean {
  return Boolean(configuredKey && configuredKey !== 'MY_GEMINI_API_KEY');
}

// Shared module-scope Gemini client for Interactions API (gemini-4-hydrogen, etc.)
export const ai = new GoogleGenAI({
  apiKey: configuredKey || 'UNCONFIGURED',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Dedicated module-scope Live API client (BidiGenerateContent & /voices require v1beta)
export const liveAi = new GoogleGenAI({
  apiKey: configuredKey || 'UNCONFIGURED',
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});
