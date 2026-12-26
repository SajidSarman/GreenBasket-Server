import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import { app, createApp } from './app.js';

let server: Server;
let baseUrl: string;

before(async () => {
  server = await new Promise<Server>((resolve) => {
    const listeningServer = app.listen(0, () => resolve(listeningServer));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not bind to a TCP address.');
  }

  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
});

test('unknown routes return the standard not-found response', async () => {
  const response = await fetch(`${baseUrl}/missing`);
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.deepEqual(body, {
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: 'The requested resource was not found.',
    },
  });
});

test('malformed JSON returns a safe validation error', async () => {
  const response = await fetch(`${baseUrl}/health`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{"invalid":',
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.deepEqual(body, {
    success: false,
    error: {
      code: 'INVALID_JSON',
      message: 'Request body contains invalid JSON.',
    },
  });
});

async function requestHealthWithReadiness(
  ensureDatabase: () => Promise<void>,
): Promise<{ status: number; body: unknown }> {
  const testApp = createApp({
    authBaseUrl: 'https://frontend.example.invalid',
    ensureDatabase,
  });
  const testServer = await new Promise<Server>((resolve) => {
    const listeningServer = testApp.listen(0, () => resolve(listeningServer));
  });
  try {
    const address = testServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Readiness test server did not bind to a TCP address.');
    }
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise<void>((resolve, reject) => {
      testServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

test('database readiness runs before every route', async () => {
  let readinessCalls = 0;
  const result = await requestHealthWithReadiness(async () => {
    readinessCalls += 1;
  });

  assert.equal(readinessCalls, 1);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    success: true,
    data: {
      status: 'ok',
      database: 'connected',
    },
  });
});

test('database readiness failures return the safe server error', async () => {
  let readinessCalled = false;
  const result = await requestHealthWithReadiness(async () => {
    readinessCalled = true;
    throw new Error('Database unavailable');
  });

  assert.equal(readinessCalled, true);
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, {
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });
});
