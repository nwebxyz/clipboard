import type { DeviceRecord } from '@clipboard/proto-gen';
import { PublicStreamService } from '@clipboard/proto-gen';
import {
  createContextValues,
  createHandlerContext,
  type HandlerContext,
} from '@connectrpc/connect';
import type { PublicCaller } from '../auth/caller';
import { callerKey } from '../pipeline';
import { deviceRecordKey } from '../services/device/check';

/**
 * A handler context as the pipeline would leave it, for tests that call a
 * handler directly: the caller, and the caller's DeviceRecord when it's
 * registered. Aborting `signal` is the client going away.
 */
export function handlerContext(
  caller: PublicCaller,
  options: { record?: DeviceRecord; signal?: AbortSignal } = {},
): HandlerContext {
  const values = createContextValues();
  values.set(callerKey, caller);
  values.set(deviceRecordKey, options.record);
  return createHandlerContext({
    service: PublicStreamService,
    method: PublicStreamService.method.subscribe,
    protocolName: 'connect',
    requestMethod: 'POST',
    url: 'http://localhost/clipboard.stream.v1.PublicStreamService/Subscribe',
    contextValues: values,
    ...(options.signal === undefined ? {} : { requestSignal: options.signal }),
  });
}
