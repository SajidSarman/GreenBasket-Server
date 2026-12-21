import mongoose from 'mongoose';
export async function connectDatabase(mongoUri) {
    if (mongoose.connection.readyState === 1) {
        return;
    }
    await mongoose.connect(mongoUri);
}
export async function disconnectDatabase() {
    if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
    }
}
