import mongoose from 'mongoose';

export async function connectDatabase(mongoUri: string): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  await mongoose.connect(mongoUri, { dbName: 'GreenBasket-DB' });
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
