import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  PutBucketCorsCommand,
} from '@aws-sdk/client-s3';
import { readSmokeEnv } from '../src/env';
import { s3Client } from '../src/storage';

/*
 * Sets up the `s3` suite's bucket the way docs/items.md ("Setting up a
 * bucket") tells an operator to: the API never creates or configures one.
 * Private (the default), with CORS for the web app's origins: PUT and GET,
 * and the Range header.
 */

const env = readSmokeEnv();
const storage = env.config.storage;
if (storage.driver !== 's3') {
  throw new Error(`${env.suite} isn't an s3 suite`);
}
const client = s3Client(storage);

try {
  await client.send(new CreateBucketCommand({ Bucket: storage.bucket }));
} catch (err) {
  if (!(err instanceof BucketAlreadyOwnedByYou)) {
    throw err;
  }
}
await client.send(
  new PutBucketCorsCommand({
    Bucket: storage.bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: [...env.config.corsOrigins],
          AllowedMethods: ['PUT', 'GET'],
          AllowedHeaders: ['Range'],
        },
      ],
    },
  }),
);
console.log(`Bucket ${storage.bucket} is ready`);
