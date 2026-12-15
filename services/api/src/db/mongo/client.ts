import { MongoClient } from 'mongodb';

/** Connects to MongoDB; the database is the URI's path. */
export async function connectMongo(uri: string): Promise<MongoClient> {
  return MongoClient.connect(uri);
}
