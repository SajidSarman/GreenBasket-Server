export interface EnvironmentConfig {
  mongoUri: string;
  betterAuthBaseUrl: string;
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
}

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
}

export interface UploadConfig {
  imgbbApiKey: string;
}

export interface AssistantConfig {
  geminiApiKey: string;
  geminiModel: string;
}

function readRequiredString(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function readBetterAuthBaseUrl(nodeEnv: EnvironmentConfig['nodeEnv']): string {
  const value = readRequiredString('BETTER_AUTH_URL');

  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (nodeEnv === 'production' && url.protocol !== 'https:')
    ) {
      throw new Error();
    }

    return url.origin;
  } catch {
    throw new Error('Invalid environment variable: BETTER_AUTH_URL');
  }
}

function readPort(): number {
  const rawPort = process.env.PORT?.trim();

  if (!rawPort) {
    return 5000;
  }

  const port = Number(rawPort);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid environment variable: PORT');
  }

  return port;
}

function readNodeEnv(): EnvironmentConfig['nodeEnv'] {
  const value = process.env.NODE_ENV?.trim() || 'development';

  if (value !== 'development' && value !== 'test' && value !== 'production') {
    throw new Error('Invalid environment variable: NODE_ENV');
  }

  return value;
}

export function getEnvironmentConfig(): EnvironmentConfig {
  const nodeEnv = readNodeEnv();

  return {
    mongoUri: readRequiredString('MONGODB_URI'),
    betterAuthBaseUrl: readBetterAuthBaseUrl(nodeEnv),
    port: readPort(),
    nodeEnv,
  };
}

function readStripeSecretKey(): string {
  const value = process.env.STRIPE_SECRET_KEY?.trim();
  if (!value) {
    throw new Error('Missing required environment variable: STRIPE_SECRET_KEY');
  }
  if (!value.startsWith('sk_test_')) {
    throw new Error('Invalid environment variable: STRIPE_SECRET_KEY');
  }
  return value;
}

function readStripeWebhookSecret(): string {
  const value = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!value) {
    throw new Error('Missing required environment variable: STRIPE_WEBHOOK_SECRET');
  }
  if (!value.startsWith('whsec_')) {
    throw new Error('Invalid environment variable: STRIPE_WEBHOOK_SECRET');
  }
  return value;
}

export function getStripeConfig(): StripeConfig {
  return {
    secretKey: readStripeSecretKey(),
    webhookSecret: readStripeWebhookSecret(),
  };
}

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

function readGeminiModel(): string {
  const value = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(value)) {
    throw new Error('Invalid environment variable: GEMINI_MODEL');
  }
  return value;
}

export function getUploadConfig(): UploadConfig {
  return {
    imgbbApiKey: readRequiredString('IMGBB_API_KEY'),
  };
}

export function getAssistantConfig(): AssistantConfig {
  return {
    geminiApiKey: readRequiredString('GEMINI_API_KEY'),
    geminiModel: readGeminiModel(),
  };
}
