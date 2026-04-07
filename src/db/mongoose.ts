import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const dbLogger = logger.child({ module: 'mongodb' });

let isConnected = false;

export async function connectMongoDB(uri: string): Promise<void> {
  if (isConnected) {
    dbLogger.debug('MongoDB already connected');
    return;
  }

  try {
    mongoose.set('strictQuery', true);

    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });

    isConnected = true;
    dbLogger.info('MongoDB connected successfully');

    mongoose.connection.on('error', (error) => {
      dbLogger.error({ error }, 'MongoDB connection error');
    });

    mongoose.connection.on('disconnected', () => {
      isConnected = false;
      dbLogger.warn('MongoDB disconnected');
    });

    mongoose.connection.on('reconnected', () => {
      isConnected = true;
      dbLogger.info('MongoDB reconnected');
    });

  } catch (error) {
    dbLogger.error({ error }, 'Failed to connect to MongoDB');
    throw error;
  }
}

export async function disconnectMongoDB(): Promise<void> {
  if (!isConnected) {
    return;
  }

  try {
    await mongoose.disconnect();
    isConnected = false;
    dbLogger.info('MongoDB disconnected');
  } catch (error) {
    dbLogger.error({ error }, 'Error disconnecting from MongoDB');
    throw error;
  }
}

export function isMongoConnected(): boolean {
  return isConnected && mongoose.connection.readyState === 1;
}
