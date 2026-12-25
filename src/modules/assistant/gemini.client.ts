export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com';
export const GEMINI_API_REVISION = '2026-05-20';

export interface GeminiGenerateInput {
  systemInstruction: string;
  prompt: string;
}

export interface GeminiAssistantProvider {
  generateText(input: GeminiGenerateInput): Promise<string>;
}

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  apiBaseUrl?: string;
  apiRevision?: string;
  fetchImpl?: typeof fetch;
}

export class GeminiProviderError extends Error {
  constructor(message = 'The grocery assistant is temporarily unavailable.') {
    super(message);
    this.name = 'GeminiProviderError';
  }
}

export class GeminiRateLimitError extends Error {
  retryAfterSeconds?: number;

  constructor(retryAfterSeconds?: number) {
    super('The grocery assistant is temporarily rate limited. Please try again later.');
    this.name = 'GeminiRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value.trim())) return undefined;
  const seconds = Number(value.trim());
  if (!Number.isSafeInteger(seconds) || seconds < 1) return undefined;
  return Math.min(seconds, 3600);
}

export function extractGeminiOutputText(payload: unknown): string {
  if (!isRecord(payload)) return '';

  const stepTexts: string[] = [];
  if (Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      if (
        !isRecord(step) ||
        step.type !== 'model_output' ||
        !Array.isArray(step.content)
      ) {
        continue;
      }
      const pieces: string[] = [];
      for (const block of step.content) {
        if (
          isRecord(block) &&
          block.type === 'text' &&
          typeof block.text === 'string'
        ) {
          pieces.push(block.text);
        }
      }
      const text = pieces.join('').trim();
      if (text) stepTexts.push(text);
    }
  }
  if (stepTexts.length > 0) return stepTexts.join('\n').trim();

  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  return '';
}

export function createGeminiClient(options: GeminiClientOptions): GeminiAssistantProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? GEMINI_API_BASE_URL).replace(/\/+$/, '');
  const apiRevision = options.apiRevision ?? GEMINI_API_REVISION;

  return {
    async generateText(input) {
      let response: Response;
      try {
        response = await fetchImpl(`${apiBaseUrl}/v1beta/interactions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': options.apiKey,
            'api-revision': apiRevision,
          },
          body: JSON.stringify({
            model: options.model,
            store: false,
            system_instruction: input.systemInstruction,
            input: input.prompt,
            generation_config: {
              max_output_tokens: 1024,
              thinking_level: 'low',
            },
          }),
        });
      } catch {
        throw new GeminiProviderError();
      }

      if (response.status === 429) {
        throw new GeminiRateLimitError(
          parseRetryAfter(response.headers.get('retry-after')),
        );
      }
      if (!response.ok) {
        throw new GeminiProviderError();
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new GeminiProviderError();
      }

      if (!isRecord(payload)) throw new GeminiProviderError();
      if (
        typeof payload.status === 'string' &&
        payload.status !== 'completed'
      ) {
        throw new GeminiProviderError();
      }

      const text = extractGeminiOutputText(payload);
      if (!text) throw new GeminiProviderError();
      return text;
    },
  };
}
