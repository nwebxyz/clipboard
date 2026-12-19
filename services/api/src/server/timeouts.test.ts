import { create, toBinary } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  DeviceInfoSchema,
  PresenceRecordSchema,
  PublicStreamService,
  SubscribeRequestSchema,
} from '@clipboard/proto-gen';
import { connect } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { topics } from '../stores/events';
import { callHeaders, newDevice } from '../testing/callers';
import { startServicesApi, type ServicesApi } from '../testing/harness';

/*
 * A connection that stops moving (a client that stops reading, or one that
 * never sends its request) is closed after PRESENCE_TTL, so it can't outlive
 * its presence record and slip past STREAM_MAX_PER_IP. A healthy stream
 * writes at least every third of it, so it never trips this.
 */

const IP = '203.0.113.7';
let api: ServicesApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

test('an idle connection is closed after PRESENCE_TTL', async () => {
  api = await startServicesApi({ env: { PRESENCE_TTL: '1s' } });
  const { port } = new URL(api.url);
  const socket = connect(Number(port), '127.0.0.1');
  let closed = false;
  socket.on('close', () => (closed = true));
  socket.on('error', () => {});
  // Headers promising a body that never comes.
  socket.write(
    'POST /clipboard.stream.v1.PublicStreamService/Subscribe HTTP/1.1\r\n' +
      'Host: localhost\r\nContent-Type: application/connect+proto\r\n' +
      'Content-Length: 100\r\n\r\n',
  );
  expect(await until(() => closed, 3000)).toBe(true);
  socket.destroy();
});

test('a healthy stream outlives several PRESENCE_TTLs', async () => {
  api = await startServicesApi({ env: { PRESENCE_TTL: '1s' } });
  const abort = new AbortController();
  const events = api
    .client(PublicStreamService, callHeaders(await newDevice()))
    .subscribe(
      { info: create(DeviceInfoSchema, { name: 'Mango' }) },
      { signal: abort.signal },
    );
  const started = Date.now();
  let heartbeats = 0;
  for await (const event of events) {
    if (event.event.case === 'heartbeat') {
      heartbeats++;
    }
    if (Date.now() - started > 3500) {
      break;
    }
  }
  expect(heartbeats).toBeGreaterThanOrEqual(6);
  abort.abort();
});

test('a stream whose client stops reading is closed and cleans up', async () => {
  api = await startServicesApi({
    env: {
      PRESENCE_TTL: '1s',
      PRESENCE_MAX_NEARBY: '3000',
      STREAM_MAX_PER_IP: '5000',
    },
  });
  const { presence, events } = api.stores;
  // A crowded network, so each presence event is most of a megabyte.
  const now = Date.now();
  for (let i = 0; i < 3000; i++) {
    await presence.open(
      create(PresenceRecordSchema, {
        streamId: `s${i}`,
        deviceId: `d${i}`,
        info: create(DeviceInfoSchema, { name: `${i}`.padEnd(250, 'n') }),
        publicIp: IP,
        createdAt: timestampFromMs(now),
        updatedAt: timestampFromMs(now),
        expiresAt: timestampFromMs(now + 3_600_000),
      }),
      5000,
    );
  }

  // A raw client that sends Subscribe, then never reads a byte.
  const body = toBinary(
    SubscribeRequestSchema,
    create(SubscribeRequestSchema, {
      info: create(DeviceInfoSchema, { name: 'Mango' }),
    }),
  );
  const envelope = Buffer.alloc(5 + body.length);
  envelope.writeUInt32BE(body.length, 1);
  envelope.set(body, 5);
  const headers = callHeaders(await newDevice(), { ip: IP });
  const socket = connect(Number(new URL(api.url).port), '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write(
    'POST /clipboard.stream.v1.PublicStreamService/Subscribe HTTP/1.1\r\n' +
      'Host: localhost\r\nContent-Type: application/connect+proto\r\n' +
      Object.entries(headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('') +
      `Content-Length: ${envelope.length}\r\n\r\n`,
  );
  socket.write(envelope);
  expect(await until(() => api!.streams.size === 1, 3000)).toBe(true);

  // Keep the network changing, so the stream keeps writing.
  let n = 0;
  const churn = setInterval(() => {
    void presence
      .update('s0', (r) => {
        r.info!.name = `renamed ${++n}`;
      })
      .then(() => events.publish(topics.ip(IP)));
  }, 300);
  try {
    expect(await until(() => api!.streams.size === 0, 20_000)).toBe(true);
  } finally {
    clearInterval(churn);
    socket.destroy();
  }
}, 40_000);
