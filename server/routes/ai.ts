import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.ts';
import { ai, isGeminiConfigured, liveAi } from '../geminiClient.ts';
import { isVercelRuntime } from '../supabaseAdmin.ts';

export const aiRouter = Router();
aiRouter.use(requireAuth);

const FALLBACK_PRESET_VOICES = [
  { id: 'Zephyr', display_name: 'Zephyr', gender: 'female', description: 'Warm, clear neutral voice' },
  { id: 'Kore', display_name: 'Kore', gender: 'female', description: 'Crisp, professional voice' },
  { id: 'Puck', display_name: 'Puck', gender: 'male', description: 'Friendly, articulate voice' },
  { id: 'Charon', display_name: 'Charon', gender: 'male', description: 'Calm, authoritative voice' },
  { id: 'Fenrir', display_name: 'Fenrir', gender: 'male', description: 'Deep, steady voice' },
  { id: 'Aoede', display_name: 'Aoede', gender: 'female', description: 'Expressive, natural voice' },
];

let cachedVoices: { expiresAt: number; voices: typeof FALLBACK_PRESET_VOICES } | null = null;

aiRouter.get('/capabilities', (_req, res) => {
  const configured = isGeminiConfigured();
  const vercel = isVercelRuntime();
  res.json({
    configured,
    liveTranslateSupported: configured && !vercel,
    textTranslateSupported: configured,
    runtime: vercel ? 'vercel' : 'node',
    models: {
      liveTranslate: 'gemini-4-live-translate',
      textTranslate: 'gemini-4-hydrogen',
    },
  });
});

aiRouter.get('/voices', async (_req, res) => {
  const now = Date.now();
  if (cachedVoices && cachedVoices.expiresAt > now) {
    res.json({ voices: cachedVoices.voices, source: 'cache' });
    return;
  }

  if (!isGeminiConfigured()) {
    res.json({ voices: FALLBACK_PRESET_VOICES, source: 'fallback' });
    return;
  }

  try {
    const result = await liveAi.voices.list({
      type: ['prebuilt'],
      page_size: 100,
    });
    const list = (result.voices ?? [])
      .filter((v) => Boolean(v.id))
      .slice(0, 60)
      .map((v) => ({
        id: String(v.id),
        display_name: String(v.display_name || v.id),
        gender: String(v.gender || ''),
        description: String(v.description || v.accent || v.language_code || ''),
      }));

    const voices = list.length > 0 ? list : FALLBACK_PRESET_VOICES;
    cachedVoices = { expiresAt: now + 300_000, voices };
    res.json({ voices, source: 'live' });
  } catch {
    res.json({ voices: FALLBACK_PRESET_VOICES, source: 'fallback' });
  }
});

const translateTextSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  targetLanguageName: z.string().trim().min(2).max(80),
  targetLanguageCode: z.string().trim().min(2).max(20),
  hospitalGlossary: z.boolean().optional().default(true),
});

aiRouter.post('/translate-text', async (req, res) => {
  if (!isGeminiConfigured()) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Please set GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  const parsed = translateTextSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid translation request.' });
    return;
  }

  const { text, targetLanguageName, targetLanguageCode, hospitalGlossary } = parsed.data;

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: text,
      system_instruction:
        `Translate the user's message naturally and accurately into ${targetLanguageName} (BCP-47: ${targetLanguageCode}). ` +
        (hospitalGlossary
          ? 'Preserve hospital biomedical asset terminology, gate pass codes (OUT/, IN/, TRF/, REP/), serial numbers, and quantities accurately. '
          : '') +
        'Return only the translated text without commentary or quotes.',
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    const translatedText = interaction.output_text?.trim() || '';
    if (!translatedText) {
      res.status(502).json({ error: 'Translation model returned an empty response.' });
      return;
    }

    res.json({ translatedText, targetLanguageCode, targetLanguageName });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Translation request failed.';
    res.status(502).json({ error: message });
  }
});
