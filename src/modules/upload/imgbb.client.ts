export interface ImageProviderUploadInput {
  data: Buffer;
  mimeType: string;
  fileName?: string;
}

export interface ImageProviderUploadResult {
  url: string;
  displayUrl: string;
  width: number | null;
  height: number | null;
}

export interface ImageUploadProvider {
  uploadImage(input: ImageProviderUploadInput): Promise<ImageProviderUploadResult>;
}

export interface ImgbbClientOptions {
  apiKey: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class ImageProviderError extends Error {
  constructor(message = 'Image upload is temporarily unavailable.') {
    super(message);
    this.name = 'ImageProviderError';
  }
}

export class ImageProviderRateLimitError extends Error {
  retryAfterSeconds?: number;

  constructor(retryAfterSeconds?: number) {
    super('The image provider is temporarily rate limited. Please try again later.');
    this.name = 'ImageProviderRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSafeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > 2048) return null;
  try {
    const url = new URL(candidate);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function readOptionalInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value.trim())) return undefined;
  const seconds = Number(value.trim());
  if (!Number.isSafeInteger(seconds) || seconds < 1) return undefined;
  return Math.min(seconds, 3600);
}

export function createImgbbClient(options: ImgbbClientOptions): ImageUploadProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? 'https://api.imgbb.com').replace(/\/+$/, '');

  return {
    async uploadImage(input) {
      const form = new URLSearchParams();
      form.set('key', options.apiKey);
      form.set('image', input.data.toString('base64'));
      const safeName = input.fileName
        ?.replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 100);
      if (safeName) form.set('name', safeName);

      let response: Response;
      try {
        response = await fetchImpl(`${apiBaseUrl}/1/upload`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        });
      } catch {
        throw new ImageProviderError();
      }

      if (response.status === 429) {
        throw new ImageProviderRateLimitError(
          parseRetryAfter(response.headers.get('retry-after')),
        );
      }
      if (!response.ok) {
        throw new ImageProviderError();
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ImageProviderError();
      }

      if (
        !isRecord(payload) ||
        payload.success !== true ||
        !isRecord(payload.data)
      ) {
        throw new ImageProviderError();
      }

      const url = readSafeHttpUrl(payload.data.url);
      if (!url) throw new ImageProviderError();
      const displayUrl = readSafeHttpUrl(payload.data.display_url) ?? url;

      return {
        url,
        displayUrl,
        width: readOptionalInteger(payload.data.width),
        height: readOptionalInteger(payload.data.height),
      };
    },
  };
}
