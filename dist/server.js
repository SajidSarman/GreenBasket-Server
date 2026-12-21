import 'dotenv/config';
import { app } from './app.js';
import { disconnectDatabase, connectDatabase } from './config/db.js';
import { getEnvironmentConfig } from './config/env.js';
let server;
let shuttingDown = false;
async function start() {
    const config = getEnvironmentConfig();
    await connectDatabase(config.mongoUri);
    server = app.listen(config.port, () => {
        console.log(`Server listening on port ${config.port}`);
    });
}
async function shutdown(signal) {
    if (shuttingDown) {
        return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully`);
    if (server) {
        await new Promise((resolve, reject) => {
            server?.close((error) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve();
            });
        });
    }
    await disconnectDatabase();
    process.exit(0);
}
process.once('SIGINT', () => {
    void shutdown('SIGINT').catch(() => process.exit(1));
});
process.once('SIGTERM', () => {
    void shutdown('SIGTERM').catch(() => process.exit(1));
});
start().catch((error) => {
    if (error instanceof Error && error.message.startsWith('Missing required environment variable')) {
        console.error(error.message);
    }
    else if (error instanceof Error && error.message.startsWith('Invalid environment variable')) {
        console.error(error.message);
    }
    else {
        console.error('Server startup failed');
    }
    void disconnectDatabase().finally(() => process.exit(1));
});
