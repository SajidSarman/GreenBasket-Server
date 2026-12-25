import {
  ImageProviderError,
  ImageProviderRateLimitError,
} from './imgbb.client.js';
import type { ImageUploadProvider } from './imgbb.client.js';

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_MULTIPART_BYTES = MAX_IMAGE_SIZE_BYTES + 64 * 1024;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export interface UploadedImageDto {
  url: string;
  displayUrl: string;
  width: number | null;
  height: number | null;
  size: number;
  mimeType: AllowedImageMimeType;
}

export interface ImageUploadService {
  uploadImage(input: {
    payload: Buffer;
    contentType: string | undefined;
  }): Promise<UploadedImageDto>;
}

export class UploadValidationError extends Error {
  constructor(message = 'The upload request is invalid.') {
    super(message);
    this.name = 'UploadValidationError';
  }
}

export class UnsupportedImageTypeError extends Error {
  constructor(message = 'Only JPEG, PNG, WebP, and GIF images are allowed.') {
    super(message);
    this.name = 'UnsupportedImageTypeError';
  }
}

export class ImageTooLargeError extends Error {
  constructor(message = 'The image exceeds the 5 MB upload limit.') {
    super(message);
    this.name = 'ImageTooLargeError';
  }
}

export class ImageUploadUnavailableError extends Error {
  constructor(message = 'Image upload is temporarily unavailable.') {
    super(message);
    this.name = 'ImageUploadUnavailableError';
  }
}

export class ImageUploadRateLimitedError extends Error {
  retryAfterSeconds?: number;

  constructor(retryAfterSeconds?: number) {
    super('The image provider is temporarily rate limited. Please try again later.');
    this.name = 'ImageUploadRateLimitedError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ParsedImageMultipart {
  data: Buffer;
  declaredMimeType?: string;
  fileName?: string;
}

function isAllowedMime(value: string): value is AllowedImageMimeType {
  return (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

function normalizeDeclaredMime(value: string): string {
  const normalized = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return normalized === 'image/jpg' ? 'image/jpeg' : normalized;
}

export function detectImageMime(data: Buffer): AllowedImageMimeType | null {
  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (data.length >= 6) {
    const signature = data.subarray(0, 6).toString('ascii');
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return 'image/gif';
    }
  }
  return null;
}

function extractBoundary(contentType: string | undefined): string {
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) {
    throw new UploadValidationError('A multipart/form-data image upload is required.');
  }
  const match = contentType.match(/;\s*boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || /[\r\n]/.test(boundary)) {
    throw new UploadValidationError('The multipart boundary is invalid.');
  }
  return boundary;
}

function parseHeaders(rawHeaders: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of rawHeaders.split('\r\n')) {
    if (!line) continue;
    const separator = line.indexOf(':');
    if (separator <= 0) throw new UploadValidationError();
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (!name || headers.has(name)) throw new UploadValidationError();
    headers.set(name, value);
  }
  return headers;
}

function parseContentDisposition(
  value: string | undefined,
): { type: string; parameters: Map<string, string> } | null {
  if (!value) return null;
  const segments = value.split(';');
  const type = segments.shift()?.trim().toLowerCase() ?? '';
  const parameters = new Map<string, string>();
  for (const segment of segments) {
    const separator = segment.indexOf('=');
    if (separator <= 0) continue;
    const name = segment.slice(0, separator).trim().toLowerCase();
    let rawValue = segment.slice(separator + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      rawValue = rawValue.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    parameters.set(name, rawValue);
  }
  return { type, parameters };
}

export function parseImageMultipart(
  contentType: string | undefined,
  body: Buffer,
): ParsedImageMultipart {
  const boundary = extractBoundary(contentType);
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new UploadValidationError('An image file is required.');
  }

  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  const firstDelimiter = body.indexOf(delimiter);
  if (firstDelimiter < 0) {
    throw new UploadValidationError('The multipart upload is malformed.');
  }

  let position = firstDelimiter + delimiter.length;
  let imagePart: ParsedImageMultipart | null = null;
  let partCount = 0;

  while (true) {
    if (body[position] === 0x2d && body[position + 1] === 0x2d) {
      break;
    }
    if (body[position] !== 0x0d || body[position + 1] !== 0x0a) {
      throw new UploadValidationError('The multipart upload is malformed.');
    }
    position += 2;

    const headerEnd = body.indexOf('\r\n\r\n', position);
    if (headerEnd < 0 || headerEnd - position > 4096) {
      throw new UploadValidationError('The multipart upload is malformed.');
    }
    const headers = parseHeaders(body.subarray(position, headerEnd).toString('latin1'));
    position = headerEnd + 4;

    const nextDelimiter = body.indexOf(delimiter, position);
    if (nextDelimiter < 2) {
      throw new UploadValidationError('The multipart upload is malformed.');
    }
    if (body[nextDelimiter - 2] !== 0x0d || body[nextDelimiter - 1] !== 0x0a) {
      throw new UploadValidationError('The multipart upload is malformed.');
    }
    const content = body.subarray(position, nextDelimiter - 2);
    position = nextDelimiter + delimiter.length;
    partCount += 1;
    if (partCount > 1) {
      throw new UploadValidationError('Exactly one image file part is allowed.');
    }

    const disposition = parseContentDisposition(headers.get('content-disposition'));
    if (
      !disposition ||
      disposition.type !== 'form-data' ||
      disposition.parameters.get('name') !== 'image'
    ) {
      throw new UploadValidationError('The image file must use the "image" form field.');
    }
    if (content.length === 0) {
      throw new UploadValidationError('The image file is empty.');
    }

    const rawDeclaredType = headers.get('content-type');
    const declaredMimeType = rawDeclaredType
      ? normalizeDeclaredMime(rawDeclaredType)
      : undefined;
    const rawFileName = disposition.parameters.get('filename')?.trim();
    imagePart = {
      data: content,
      ...(declaredMimeType ? { declaredMimeType } : {}),
      ...(rawFileName ? { fileName: rawFileName.slice(0, 255) } : {}),
    };
  }

  if (!imagePart) {
    throw new UploadValidationError('An image file is required.');
  }
  return imagePart;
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

function normalizeDimension(value: number | null): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function createImageUploadService(options: {
  provider: ImageUploadProvider;
}): ImageUploadService {
  return {
    async uploadImage(input) {
      const parsed = parseImageMultipart(input.contentType, input.payload);
      if (parsed.data.byteLength > MAX_IMAGE_SIZE_BYTES) {
        throw new ImageTooLargeError();
      }

      const detectedMimeType = detectImageMime(parsed.data);
      if (!detectedMimeType || !isAllowedMime(detectedMimeType)) {
        throw new UnsupportedImageTypeError();
      }
      if (
        parsed.declaredMimeType &&
        parsed.declaredMimeType !== detectedMimeType
      ) {
        throw new UnsupportedImageTypeError();
      }

      let uploaded;
      try {
        uploaded = await options.provider.uploadImage({
          data: parsed.data,
          mimeType: detectedMimeType,
          ...(parsed.fileName ? { fileName: parsed.fileName } : {}),
        });
      } catch (error) {
        if (error instanceof ImageProviderRateLimitError) {
          throw new ImageUploadRateLimitedError(error.retryAfterSeconds);
        }
        if (error instanceof ImageProviderError) {
          throw new ImageUploadUnavailableError();
        }
        throw new ImageUploadUnavailableError();
      }

      const url = readSafeHttpUrl(uploaded.url);
      if (!url) throw new ImageUploadUnavailableError();
      const displayUrl = readSafeHttpUrl(uploaded.displayUrl) ?? url;

      return {
        url,
        displayUrl,
        width: normalizeDimension(uploaded.width),
        height: normalizeDimension(uploaded.height),
        size: parsed.data.byteLength,
        mimeType: detectedMimeType,
      };
    },
  };
}
