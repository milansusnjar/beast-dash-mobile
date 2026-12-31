import { afterEach, describe, expect, test } from 'bun:test';
import type { HttpRequest, Server } from '../src/core/contract';
import { CRASH_WINDOW_MS, createCrashes, MAX_CRASH, MAX_CRASHES } from '../src/core/crashes';
import { catchErrors } from '../src/platform/crashes';

const TOKEN = 't'.repeat(43);
const SERVER = { url: 'https://box.tail1.ts.net:8787/', token: TOKEN } as Server;

const phone = ({ server = SERVER as Server | null, http = async () => 200 } = {}) => {
  const requests: HttpRequest[] = [];
  const clock = { now: 0 };
  const ports = {
    async http(request: HttpRequest) {
      requests.push(request);
      return { status: await http(), headers: {}, text: async () => '{"ok":true}', stream: async function* () {} };
    },
    after: () => () => {},
    now: () => clock.now,
    secrets: { read: async () => server, write: async () => {} },
  };
  const crashes = createCrashes(ports, 'Beast Dash app ios 1 (2)');
  return { crashes, requests, clock, sent: () => requests.map(request => JSON.parse(request.body as string)) };
};

const settled = () => new Promise(next => setImmediate(next));

describe('an error nobody caught', () => {
  test('goes to the paired dashboard with its name, message, stack and screen', async () => {
    const { crashes, requests, sent } = phone();
    crashes.at('Chat');
    const error = new TypeError('no turns');
    error.stack = 'TypeError: no turns\n    at rows (main.js:1:2)';
    crashes.report(error);
    await settled();
    expect(requests[0]).toMatchObject({ method: 'POST', url: 'https://box.tail1.ts.net:8787/api/clientlog', headers: { authorization: `Bearer ${TOKEN}` } });
    expect(sent()).toEqual([{ ua: 'Beast Dash app ios 1 (2)', msg: error.stack, where: 'Chat' }]);
  });

  test('leaves out the server address and the token, then is cut', async () => {
    const { crashes, sent } = phone();
    const error = new Error(`https://box.tail1.ts.net:8787/api/x BOX.tail1.ts.net ${TOKEN} ${'a'.repeat(2000)}`);
    error.stack = undefined;
    crashes.report(error);
    await settled();
    expect(sent()[0].msg).toStartWith('Error: [server]/api/x [server] [token] aaa');
    expect(sent()[0].msg).toHaveLength(MAX_CRASH);
  });

  test('sends the same message once a minute and at most five a minute', async () => {
    const { crashes, clock, sent } = phone();
    crashes.report('again');
    crashes.report('again');
    for (let i = 0; i < MAX_CRASHES + 2; i++) crashes.report(`other ${i}`);
    await settled();
    expect(sent().map(one => one.msg)).toEqual(['again', 'other 0', 'other 1', 'other 2', 'other 3']);
    clock.now = CRASH_WINDOW_MS;
    crashes.report('again');
    await settled();
    expect(sent()).toHaveLength(MAX_CRASHES + 1);
  });

  test('sends nothing when not paired, and nothing of a value that is not an Error', async () => {
    const alone = phone({ server: null });
    alone.crashes.report(new Error('early'));
    const paired = phone();
    paired.crashes.report({ text: 'a chat' });
    await settled();
    expect(alone.requests).toEqual([]);
    expect(paired.sent()[0].msg).toBe('Something that is not an Error was thrown');
  });

  test('drops a report that fails, without reporting it', async () => {
    const { crashes, requests } = phone({ http: () => Promise.reject(new Error('offline')) });
    crashes.report(new Error('once'));
    await settled();
    await settled();
    expect(requests).toHaveLength(1);
  });
});

describe('the hooks of the runtime', () => {
  const real = { setTimeout, setInterval, reportError: globalThis.reportError };
  afterEach(() => {
    Object.assign(globalThis, real);
    Reflect.deleteProperty(globalThis, 'HermesInternal');
  });

  test('see a timer, a render crash and a rejection, and keep the old handling', () => {
    const runs: (() => void)[] = [], shown: unknown[] = [], seen: unknown[] = [];
    let reject = (_id: number, _rejection: unknown) => {};
    const run = (callback: () => void) => runs.push(callback);
    Object.assign(globalThis, {
      setTimeout: run,
      setInterval: run,
      reportError: (error: unknown) => shown.push(error),
      HermesInternal: { enablePromiseRejectionTracker: (options: { onUnhandled: typeof reject }) => (reject = options.onUnhandled) },
    });
    catchErrors(error => seen.push(error));
    const boom = (what: string) => () => {
      throw what;
    };
    setTimeout(boom('timer'), 1);
    setInterval(boom('interval'), 1);
    for (const callback of runs) expect(callback).toThrow();
    globalThis.reportError('render');
    reject(0, 'rejection');
    expect(seen).toEqual(['timer', 'interval', 'render', 'rejection']);
    expect(shown).toEqual(['render']);
  });
});
