import mongoose from 'mongoose';

let pendingConnection: Promise<void> | null = null;

export async function connectDatabase(mongoUri: string): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  if (pendingConnection) {
    await pendingConnection;
    return;
  }

  if (mongoose.connection.readyState === 2) {
    await mongoose.connection.asPromise();
    return;
  }

  const attempt = mongoose.connect(mongoUri, { dbName: 'GreenBasket-DB' }).then(
    () => undefined,
  );
  pendingConnection = attempt;
  try {
    await attempt;
  } finally {
    if (pendingConnection === attempt) pendingConnection = null;
  }
}

export async function disconnectDatabase(): Promise<void> {
  pendingConnection = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
