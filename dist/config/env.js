function readRequiredString(name) {
    const value = process.env[name]?.trim();
    if (!value) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}
function readBetterAuthBaseUrl(nodeEnv) {
    const value = readRequiredString('BETTER_AUTH_BASE_URL');
    try {
        const url = new URL(value);
        if ((url.protocol !== 'https:' && url.protocol !== 'http:') ||
            url.username ||
            url.password ||
            url.pathname !== '/' ||
            url.search ||
            url.hash ||
            (nodeEnv === 'production' && url.protocol !== 'https:')) {
            throw new Error();
        }
        return url.origin;
    }
    catch {
        throw new Error('Invalid environment variable: BETTER_AUTH_BASE_URL');
    }
}
function readPort() {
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
function readNodeEnv() {
    const value = process.env.NODE_ENV?.trim() || 'development';
    if (value !== 'development' && value !== 'test' && value !== 'production') {
        throw new Error('Invalid environment variable: NODE_ENV');
    }
    return value;
}
export function getEnvironmentConfig() {
    const nodeEnv = readNodeEnv();
    return {
        mongoUri: readRequiredString('MONGODB_URI'),
        betterAuthBaseUrl: readBetterAuthBaseUrl(nodeEnv),
        port: readPort(),
        nodeEnv,
    };
}
