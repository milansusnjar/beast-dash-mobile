import { expect, test } from 'bun:test';
import { createApi } from '../../src/core/api';
import type { Project } from '../../src/core/contract';
import { createNewChat, dashboardUrl, disconnect, trackedKv } from '../../src/core/newchat';
import { Kv, SERVER, TOKEN, rng, seeds, settle, watchLogs, world, type Reply } from './kit';

const project = { id: 'p-1', name: 'one', path: '/dev/one' } as Project;

const setup = (handler: () => Reply | Promise<Reply>, kv = new Kv()) => {
  const w = world(handler, { kv });
  const chat = createNewChat({ kv, api: createApi(w.ports, SERVER), link: () => 'live', onUnpaired: () => {} });
  return { ...w, chat };
};

test('new chat under every failure: a double tap asks once, and one that may have started is not confirmed', async () => {
  const fates = { ok: 'ok', lost: 'unconfirmed', hang: 'unconfirmed', 500: 'unconfirmed', cut: 'unconfirmed', refused: 'refused', 401: 'unpaired' };
  for (const seed of seeds(200)) {
    const r = rng(seed);
    let asked = 0;
    let fate = 'ok';
    const s = setup(() => {
      asked++;
      if (fate === 'lost') throw new Error('reset');
      if (fate === 'hang') return new Promise<Reply>(() => {});
      if (fate === '500') return { status: 500, text: '' };
      if (fate === 'cut') return { text: '{"ok":tr' };
      if (fate === 'refused') return { status: 409, json: { ok: false, error: 'no' } };
      if (fate === '401') return { status: 401, json: { error: 'x', pair: true } };
      return { json: { ok: true, name: 'claude-n', empty: true } };
    });
    for (let i = 0; i < 4; i++) {
      const [next, outcome] = r.pick(Object.entries(fates));
      fate = next;
      const both = Promise.all([s.chat.create(project, 'personal'), s.chat.create(project, 'personal')]);
      await settle();
      await s.clock.advance(60_000);
      const [result] = await both;
      const where = `seed ${seed} step ${i} ${fate}`;
      expect(result.ok ? 'ok' : result.reason, where).toBe(outcome);
      expect(asked, where).toBe(i + 1);
    }
  }
}, 20000);

test('broken saved values do not stop the new chat screen', () => {
  for (const broken of ['{', '5', '[]', 'null', '{"text":5}', '[1,null]']) {
    const kv = new Kv();
    for (const key of ['newchat.recent', 'kv.keys']) kv.data.set(key, broken);
    const s = setup(() => ({ json: {} }), kv);
    expect(() => { s.chat.recent(); trackedKv(kv).set('a', 'b'); }, broken).not.toThrow();
  }
});

test('Disconnect leaves nothing behind, whatever push and the server do and whenever the app dies', async () => {
  const works: (() => Promise<unknown>)[] = [async () => {}, async () => { throw new Error('x'); }, () => new Promise(() => {}), () => { throw new Error('native module missing'); }];
  for (const [i, work] of works.entries()) {
    const w = world(() => ({ json: {} }));
    const kv = trackedKv(w.kv);
    kv.set('outbox.claude-one', 'private text');
    kv.set('cache.claude-one', 'private page');
    let stopped = false;
    const done = disconnect({ ...w.ports, kv }, { stop: () => { stopped = true; } }, work, work).catch(() => {});
    await w.clock.advance(10_000);
    await done;
    kv.set('late.write', 'private late');
    expect({ stopped, token: w.secrets.value, left: w.kv.dump() }, `push ${i}`).toEqual({ stopped: true, token: null, left: '[]' });
  }
});

test('killed between any two writes, a tracked key is still found by the next Disconnect', () => {
  for (let kill = 1; kill <= 6; kill++) {
    const kv = new Kv();
    let disk: Kv | null = null;
    kv.beforeWrite = (n) => { if (n === kill) disk = kv.copy(); };
    const tracked = trackedKv(kv);
    tracked.set('a', '1');
    tracked.set('b', '2');
    tracked.remove('a');
    if (!disk) continue;
    trackedKv(disk).wipe();
    expect((disk as Kv).dump(), `write ${kill}`).toBe('[]');
  }
});

test('the token is not in a browser link, a result, or a log', async () => {
  const logs = watchLogs();
  const seen = [dashboardUrl(SERVER, 'claude-one'), dashboardUrl(SERVER)];
  try {
    const s = setup(() => { throw new Error('connection reset'); });
    seen.push(JSON.stringify(await s.chat.create(null, 'personal')), s.kv.dump());
    await settle();
  } finally {
    logs.restore();
  }
  expect([...seen, ...logs.lines].join('\n')).not.toContain(TOKEN);
});
