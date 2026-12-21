export interface EnvironmentConfig {
  mongoUri: string;
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
}

function readRequiredString(name: 'MONGODB_URI'): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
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
  return {
    mongoUri: readRequiredString('MONGODB_URI'),
    port: readPort(),
    nodeEnv: readNodeEnv(),
  };
}
