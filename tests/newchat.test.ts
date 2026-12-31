import { describe, expect, test } from 'bun:test';
import { createApi } from '../src/core/api';
import { createCache } from '../src/core/cache';
import type { DashState, HttpRequest, HttpResponse, KeyValue, Link, Project, Server, Session, Turn } from '../src/core/contract';
import {
  createNewChat,
  dashboardUrl,
  disconnect,
  findProjects,
  lastAnswer,
  loginFor,
  loginName,
  newChatHere,
  projectName,
  projectsInOrder,
  PUSH_OFF_MS,
  renameChat,
  trackedKv,
} from '../src/core/newchat';
import { createOutbox, createWrite } from '../src/core/outbox';

const server = { url: 'https://dash.example/', token: 'secret' };

const memory = () => {
  const map = new Map<string, string>();
  const kv: KeyValue = {
    get: key => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: key => void map.delete(key),
  };
  return { map, kv };
};

const response = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  text: async () => JSON.stringify(body),
  stream: async function* () {},
});

const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, name: id, path: `/home/u/dev/${id}`, ...extra });

const session = (name: string, id: string, lastEventAt: number): Session => ({ name, project: id, claude: { state: 'idle', lastEventAt } });

const dash = (settings: object = {}, accounts = ['personal', 'company']) =>
  ({ host: { home: '/home/u', devRoot: '/home/u/dev', accounts }, settings }) as unknown as DashState;

const rig = (answer: (req: HttpRequest) => Promise<HttpResponse>, link: Link = 'live') => {
  const requests: HttpRequest[] = [];
  let unpaired = 0;
  const api = createApi({ http: req => (requests.push(req), answer(req)), after: () => () => {} }, server);
  const chats = createNewChat({ kv: memory().kv, api, link: () => link, onUnpaired: () => unpaired++ });
  return { requests, chats, unpaired: () => unpaired };
};

const created = () => async () => response(200, { ok: true, name: 'claude-atlas', empty: true });

describe('project order and search', () => {
  const all = [project('a'), project('b'), project('c'), project('gone', { hidden: true })];

  test('last used first, then running chats by last event, then the server order', () => {
    const order = projectsInOrder(all, [session('x', 'a', 1), session('y', 'c', 5)], ['b', 'missing', 'gone']);
    expect(order.map(p => p.id)).toEqual(['b', 'c', 'a']);
  });

  test('every word must match, matches in the name come first', () => {
    const list = [project('one', { org: 'tide' }), project('tide-table', { org: 'other' })];
    expect(findProjects(list, 'tide', '/home/u/dev').map(p => p.id)).toEqual(['tide-table', 'one']);
    expect(findProjects(list, 'tide zzz', '/home/u/dev')).toEqual([]);
    expect(findProjects(list, '  ', '/home/u/dev')).toHaveLength(2);
  });

  test('two projects with one name show their folder', () => {
    const list = [project('1', { name: 'api', path: '/home/u/dev/x/api' }), project('2', { name: 'api', path: '/home/u/dev/y/api' })];
    expect(projectName(list[0]!, list, '/home/u/dev')).toBe('x/api');
  });
});

describe('which login', () => {
  const locked = { folderAccounts: [{ path: '~/dev/work/', account: 'company' }] };

  test('the chosen one, else personal', () => {
    expect(loginFor(dash(), '/home/u/dev/a', 'company').account).toBe('company');
    expect(loginFor(dash(), '/home/u/dev/a', null).account).toBe('personal');
    expect(loginFor(dash(), '/home/u/dev/a', 'deleted').account).toBe('personal');
  });

  test('a locked folder wins, the longest folder first', () => {
    expect(loginFor(dash(locked), '/home/u/dev/work/app', 'personal')).toEqual({ account: 'company', allowed: ['company'], locked: true });
    expect(loginFor(dash(locked), '/home/u/dev/workshop', 'personal').locked).toBe(false);
    const nested = {
      folderAccounts: [...locked.folderAccounts, { path: '/home/u/dev/work/own', account: 'personal', accounts: ['personal', 'company'] }],
    };
    expect(loginFor(dash(nested), '/home/u/dev/work/own/x', 'company')).toEqual({
      account: 'company',
      allowed: ['personal', 'company'],
      locked: false,
    });
  });

  test('names', () => {
    const state = dash({ accounts: [{ id: 'side', provider: 'codex' }], accountLabels: { company: 'Work' } });
    expect(loginName(state, 'side')).toBe('Side · Codex');
    expect(loginName(state, 'company')).toBe('Work');
  });
});

describe('New chat here', () => {
  const chat: Session = {
    name: 'claude-atlas-1',
    project: 'atlas',
    cwd: '/home/u/dev/atlas',
    claude: { state: 'idle', cwd: '/home/u/dev/atlas-fix', account: 'company', model: 'claude-opus-5-6', effort: 'low' },
  };
  const here = (answer: (req: HttpRequest) => Promise<HttpResponse>, link: Link = 'live') => {
    const requests: HttpRequest[] = [];
    const api = createApi({ http: req => (requests.push(req), answer(req)), after: () => () => {} }, server);
    return { requests, made: newChatHere(api, link, chat, 'opus') };
  };

  test('asks for an empty chat in the same folder with the same login, model and effort', async () => {
    const { requests, made } = here(created());
    expect(await made).toEqual({ ok: true, name: 'claude-atlas' });
    expect(requests.map(request => request.url)).toEqual(['https://dash.example/api/chat-new']);
    expect(JSON.parse(requests[0]?.body as string)).toEqual({ empty: true, cwd: '/home/u/dev/atlas-fix', account: 'company', model: 'opus', effort: 'low' });
  });

  test('says why when the server does not open it, and asks nothing without a connection', async () => {
    expect(await here(async () => response(400, { ok: false, error: 'unknown target' })).made).toEqual({ ok: false, reason: 'refused', error: 'unknown target' });
    expect(await here(async () => Promise.reject(new Error('lost'))).made).toMatchObject({ ok: false, reason: 'unconfirmed' });
    const offline = here(created(), 'offline');
    expect(await offline.made).toMatchObject({ ok: false, reason: 'not-live' });
    expect(offline.requests).toEqual([]);
  });
});

describe('the request', () => {
  test('asks for an empty chat with the project, the login and the token', async () => {
    const r = rig(created());
    expect(await r.chats.create(project('atlas'), 'company')).toEqual({ ok: true, name: 'claude-atlas' });
    const [request] = r.requests;
    expect(request?.url).toBe('https://dash.example/api/chat-new');
    expect(request?.headers?.authorization).toBe('Bearer secret');
    expect(JSON.parse(request?.body as string)).toEqual({ target: { kind: 'project', id: 'atlas' }, account: 'company', empty: true });
    expect(r.chats.recent()).toEqual(['atlas']);
  });

  test('no project means the dev folder', async () => {
    const r = rig(created());
    await r.chats.create(null, 'personal');
    expect(JSON.parse(r.requests[0]?.body as string)).toEqual({ target: { kind: 'root' }, account: 'personal', empty: true });
    expect(r.chats.recent()).toEqual([]);
  });

  test('a double tap makes one chat', async () => {
    const r = rig(created());
    const [first, second] = await Promise.all([r.chats.create(null, 'personal'), r.chats.create(null, 'personal')]);
    expect(r.requests).toHaveLength(1);
    expect(second).toEqual(first);
    await r.chats.create(null, 'personal');
    expect(r.requests).toHaveLength(2);
  });

  test('nothing is sent while the link is not live', async () => {
    const r = rig(created(), 'stale');
    expect(await r.chats.create(null, 'personal')).toMatchObject({ ok: false, reason: 'not-live' });
    expect(r.requests).toHaveLength(0);
  });

  test('refused', async () => {
    const r = rig(async () => response(400, { ok: false, error: 'unknown target' }));
    expect(await r.chats.create(project('atlas'), 'personal')).toEqual({ ok: false, reason: 'refused', error: 'unknown target' });
    expect(r.chats.recent()).toEqual([]);
  });

  test('lost answer, server error and proxy timeout are not confirmed and not repeated', async () => {
    for (const answer of [
      async () => Promise.reject(new Error('reset')),
      async () => response(500, { error: 'boom' }),
      async () => response(504, {}),
      async () => response(200, { ok: true }),
    ]) {
      const r = rig(answer);
      expect(await r.chats.create(project('atlas'), 'personal')).toMatchObject({ ok: false, reason: 'unconfirmed' });
      expect(r.requests).toHaveLength(1);
    }
  });

  test('unpaired', async () => {
    const r = rig(async () => response(401, { error: 'This device is not paired', pair: true }));
    expect(await r.chats.create(project('atlas'), 'personal')).toMatchObject({ reason: 'unpaired' });
    expect(r.unpaired()).toBe(1);
  });
});

describe('chat menu', () => {
  test('rename posts the trimmed, cut label once', async () => {
    const requests: HttpRequest[] = [];
    const write = createWrite({ http: async req => (requests.push(req), response(200, { ok: true })), after: () => () => {} }, server);
    expect(await renameChat(write, 'live', 'claude-atlas', `  ${'x'.repeat(80)} `)).toEqual({ ok: true });
    expect(requests[0]?.url).toBe('https://dash.example/api/claude-label');
    expect(JSON.parse(requests[0]?.body as string)).toEqual({ session: 'claude-atlas', label: 'x'.repeat(60) });
    expect(await renameChat(write, 'offline', 'claude-atlas', 'n')).toMatchObject({ ok: false, reason: 'offline' });
    expect(requests).toHaveLength(1);
  });

  test('last answer is the text of the last assistant turn that has any', () => {
    const turns: Turn[] = [
      { id: '1', role: 'assistant', steps: [{ k: 'text', text: 'old' }] },
      { id: '2', role: 'assistant', steps: [{ k: 'text', text: 'one' }, { k: 'tool', id: 't', name: 'Read', what: 'a' }, { k: 'text', text: 'two' }] },
      { id: '3', role: 'user', text: 'and?' },
      { id: '4', role: 'assistant', steps: [{ k: 'tool', id: 'u', name: 'Read', what: 'b' }] },
    ];
    expect(lastAnswer(turns)).toBe('one\n\ntwo');
    expect(lastAnswer([])).toBeNull();
  });

  test('browser address', () => {
    expect(dashboardUrl(server, 'claude-a b')).toBe('https://dash.example/?term=claude-a%20b');
    expect(dashboardUrl(server)).toBe('https://dash.example/');
  });
});

describe('disconnect', () => {
  const setup = () => {
    const store = memory();
    const kv = trackedKv(store.kv);
    const cache = createCache(kv);
    cache.saveState(server.url, { ...dash(), projects: [], runtime: { ts: 0, sessions: [] } } as unknown as DashState, 1);
    cache.saveChat(server.url, 'claude-atlas', { turns: ['chat text'] }, 1);
    const outbox = createOutbox({
      ports: { now: () => 1, newId: () => 'id', after: () => () => {}, kv },
      write: async () => ({ kind: 'unconfirmed', error: 'Not confirmed' }),
      link: () => 'live',
    });
    outbox.setDraft('claude-atlas', 'a draft');
    outbox.setDraft('claude-closed-long-ago', 'another draft');
    createNewChat({ kv, api: createApi({ http: async () => response(200, {}), after: () => () => {} }, server), link: () => 'live', onUnpaired: () => {} }).chooseLogin('company');
    const steps: string[] = [];
    let secret: Server | null = { ...server, deviceId: 'd', name: 'n' };
    const timers: (() => void)[] = [];
    const ports = {
      kv,
      after: (ms: number, fn: () => void) => {
        expect(ms).toBe(PUSH_OFF_MS);
        timers.push(fn);
        return () => {};
      },
      secrets: {
        read: async () => secret,
        write: async (next: Server | null) => {
          secret = next;
          steps.push('secret');
        },
      },
    };
    const connection = { stop: () => void steps.push('stop') };
    return { store, kv, outbox, ports, connection, steps, timers, secret: () => secret };
  };

  test('one cached chat can be dropped alone', () => {
    const cache = createCache(memory().kv);
    cache.saveChat(server.url, 'claude-side', { turns: [] }, 1);
    cache.saveChat(server.url, 'claude-atlas', { turns: [] }, 2);
    cache.dropChat('claude-side');
    expect(cache.chat(server.url, 'claude-side')).toBeNull();
    expect(cache.chat(server.url, 'claude-atlas')).not.toBeNull();
  });

  test('deletes cached chats, drafts, unconfirmed messages and the token', async () => {
    const s = setup();
    await s.outbox.send('claude-atlas', 'did it arrive', 'now');
    expect([...s.store.map.values()].join()).toContain('did it arrive');
    await disconnect(s.ports, s.connection, async () => void s.steps.push('push'), async () => void s.steps.push('revoke'));
    expect([...s.store.map.keys()]).toEqual([]);
    expect(s.secret()).toBeNull();
    expect(s.steps).toEqual(['push', 'stop', 'revoke', 'secret']);
  });

  test('a token that cannot be deleted keeps the saved chats and drafts', async () => {
    const s = setup();
    const before = [...s.store.map.keys()];
    const ports = { ...s.ports, secrets: { ...s.ports.secrets, write: async () => Promise.reject(new Error('locked')) } };
    await expect(disconnect(ports, s.connection, async () => {}, async () => {})).rejects.toThrow('locked');
    expect([...s.store.map.keys()]).toEqual(before);
  });

  test('a late write from an old outbox leaves nothing behind', async () => {
    const s = setup();
    await disconnect(s.ports, s.connection, async () => {}, async () => {});
    s.outbox.setDraft('claude-atlas', 'typed late');
    expect([...s.store.map.keys()]).toEqual([]);
  });

  test('keys written before a restart are deleted too', async () => {
    const s = setup();
    trackedKv(s.store.kv).wipe();
    expect([...s.store.map.keys()]).toEqual([]);
  });

  test('a server that fails or hangs does not stop it', async () => {
    const failed = setup();
    const offline = async () => Promise.reject(new Error('offline'));
    await disconnect(failed.ports, failed.connection, offline, offline);
    expect(failed.secret()).toBeNull();
    const hung = setup();
    const done = disconnect(hung.ports, hung.connection, () => new Promise(() => {}), () => new Promise(() => {}));
    hung.timers[0]!();
    await Bun.sleep(0);
    expect(hung.secret()).not.toBeNull();
    hung.timers[1]!();
    await done;
    expect(hung.secret()).toBeNull();
    expect([...hung.store.map.keys()]).toEqual([]);
  });
});
