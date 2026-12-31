import type { Api } from './api';
import type {
  ChatTarget,
  Connection,
  DashState,
  KeyValue,
  Link,
  Ports,
  Project,
  Server,
  Session,
  Turn,
} from './contract';
import type { Write, WriteResult } from './outbox';

export const MAX_LABEL = 60;
export const PUSH_OFF_MS = 5000;

const INDEX_KEY = 'kv.keys';
const RECENT_KEY = 'newchat.recent';
const LOGIN_KEY = 'newchat.login';
const RECENT_MAX = 12;

const NOT_CONFIRMED = 'Not confirmed. The chat may have started, so check the list before you try again.';
const NOT_LIVE = 'No connection to the server';

export interface TrackedKv extends KeyValue {
  wipe(): void;
}

export interface LoginChoice {
  account: string;
  allowed: string[];
  locked: boolean;
}

export type Created =
  | { ok: true; name: string }
  | { ok: false; reason: 'not-live' | 'unpaired' | 'unconfirmed' | 'refused'; error: string };

export interface NewChatDeps {
  kv: KeyValue;
  api: Pick<Api, 'chatNew'>;
  link(): Link;
  onUnpaired(): void;
}

export interface NewChat {
  recent(): string[];
  chosenLogin(): string | null;
  chooseLogin(account: string): void;
  create(project: Project | null, account: string): Promise<Created>;
}

const readJson = (kv: KeyValue, key: string): unknown => {
  try {
    return JSON.parse(kv.get(key) ?? 'null');
  } catch {
    return null;
  }
};

const stringsAt = (kv: KeyValue, key: string): string[] => {
  const value = readJson(kv, key);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
};

export function trackedKv(kv: KeyValue): TrackedKv {
  const keys = new Set(stringsAt(kv, INDEX_KEY));
  let sealed = false;
  const index = () => kv.set(INDEX_KEY, JSON.stringify([...keys]));
  return {
    get: key => kv.get(key),
    set(key, value) {
      if (sealed) return;
      if (!keys.has(key)) {
        keys.add(key);
        index();
      }
      kv.set(key, value);
    },
    remove(key) {
      kv.remove(key);
      if (keys.delete(key)) index();
    },
    wipe() {
      sealed = true;
      for (const key of keys) kv.remove(key);
      keys.clear();
      kv.remove(INDEX_KEY);
    },
  };
}

export function projectsInOrder(projects: Project[], sessions: Session[], recent: string[]): Project[] {
  const visible = projects.filter(project => !project.hidden);
  const byId = new Map(visible.map(project => [project.id, project]));
  const running = sessions
    .filter(session => session.project && session.claude)
    .sort((a, b) => (b.claude?.lastEventAt ?? 0) - (a.claude?.lastEventAt ?? 0))
    .map(session => session.project ?? '');
  const first = [...recent, ...running].flatMap(id => byId.get(id) ?? []);
  return [...new Set([...first, ...visible])];
}

const relPath = (project: Project, devRoot: string) =>
  project.path.startsWith(`${devRoot}/`) ? project.path.slice(devRoot.length + 1) : project.path;

export const projectName = (project: Project, all: Project[], devRoot: string): string =>
  all.some(other => other.id !== project.id && other.name === project.name)
    ? relPath(project, devRoot).split('/').slice(-2).join('/')
    : project.name;

export function findProjects(projects: Project[], query: string, devRoot: string): Project[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (p: Project) => [p.name, p.org, p.group, relPath(p, devRoot)].join(' ').toLowerCase();
  const byName = (p: Project) => (words.every(word => p.name.toLowerCase().includes(word)) ? 0 : 1);
  return projects.filter(p => words.every(word => text(p).includes(word))).sort((a, b) => byName(a) - byName(b));
}

const loginsOf = (state: DashState) => state.settings.accounts ?? [];

export const loginName = (state: DashState, account: string): string => {
  const builtIn = account === 'personal' || account === 'company';
  const label = state.settings.accountLabels?.[account] || (builtIn ? account : account.charAt(0).toUpperCase() + account.slice(1));
  return loginsOf(state).some(login => login.id === account && login.provider === 'codex') ? `${label} · Codex` : label;
};

export function loginFor(state: DashState, cwd: string, chosen: string | null): LoginChoice {
  const ids = state.host.accounts?.length ? state.host.accounts : ['personal', 'company'];
  const folder = (state.settings.folderAccounts ?? [])
    .flatMap(({ path, account, accounts }) => {
      if (!path || !ids.includes(account)) return [];
      const dir = path.replace(/^~(?=\/|$)/, state.host.home).replace(/(.)\/+$/, '$1');
      const all = [...new Set([account, ...(accounts ?? [])])].filter(id => ids.includes(id));
      return cwd === dir || cwd.startsWith(`${dir}/`) ? [{ dir, account, all }] : [];
    })
    .sort((a, b) => b.dir.length - a.dir.length)[0];
  const allowed = folder?.all ?? ids;
  const usual = chosen ?? 'personal';
  const account = allowed.includes(usual) ? usual : folder?.account ?? allowed[0] ?? 'personal';
  return { account, allowed, locked: !!folder && allowed.length === 1 };
}

export function createNewChat({ kv, api, link, onUnpaired }: NewChatDeps): NewChat {
  let flight: Promise<Created> | null = null;

  const run = async (project: Project | null, account: string): Promise<Created> => {
    if (link() !== 'live') return { ok: false, reason: 'not-live', error: NOT_LIVE };
    const target: ChatTarget = project ? { kind: 'project', id: project.id } : { kind: 'root' };
    const reply = await api.chatNew({ target, account, empty: true });
    if (reply.ok && reply.data.name) {
      if (project) {
        const ids = [project.id, ...stringsAt(kv, RECENT_KEY).filter(id => id !== project.id)];
        kv.set(RECENT_KEY, JSON.stringify(ids.slice(0, RECENT_MAX)));
      }
      return { ok: true, name: reply.data.name };
    }
    if (reply.ok || reply.failure === 'lost' || (reply.status ?? 0) >= 500)
      return { ok: false, reason: 'unconfirmed', error: NOT_CONFIRMED };
    if (reply.failure !== 'unpaired') return { ok: false, reason: 'refused', error: reply.error };
    onUnpaired();
    return { ok: false, reason: 'unpaired', error: reply.error };
  };

  return {
    recent: () => stringsAt(kv, RECENT_KEY),
    chosenLogin: () => kv.get(LOGIN_KEY),
    chooseLogin: account => kv.set(LOGIN_KEY, account),
    create(project, account) {
      flight ??= run(project, account).finally(() => {
        flight = null;
      });
      return flight;
    },
  };
}

export async function menuWrite(write: Write, link: Link, path: string, body: Record<string, unknown>): Promise<WriteResult> {
  if (link !== 'live') return { ok: false, reason: 'offline', error: NOT_LIVE };
  const outcome = await write(path, body);
  if (outcome.kind === 'ok') return { ok: true };
  return { ok: false, reason: outcome.kind, error: outcome.error };
}

export const renameChat = (write: Write, link: Link, session: string, label: string): Promise<WriteResult> =>
  menuWrite(write, link, 'claude-label', { session, label: label.trim().slice(0, MAX_LABEL) });

export const killChat = (write: Write, link: Link, session: string): Promise<WriteResult> => menuWrite(write, link, 'stop', { session });

export async function newChatHere(api: Pick<Api, 'chatNew'>, link: Link, session: Session, model: string | undefined): Promise<Created> {
  if (link !== 'live') return { ok: false, reason: 'not-live', error: NOT_LIVE };
  const { account, effort, cwd } = session.claude ?? {};
  const reply = await api.chatNew({
    empty: true,
    cwd: cwd ?? session.cwd ?? undefined,
    account: account ?? undefined,
    model,
    effort: effort ?? undefined,
  });
  if (reply.ok && reply.data.name) return { ok: true, name: reply.data.name };
  if (reply.ok || reply.failure === 'lost' || (reply.status ?? 0) >= 500) return { ok: false, reason: 'unconfirmed', error: NOT_CONFIRMED };
  return { ok: false, reason: reply.failure === 'unpaired' ? 'unpaired' : 'refused', error: reply.error };
}

export function lastAnswer(turns: Turn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.role !== 'assistant') continue;
    const text = (turn.steps ?? []).flatMap(step => (step.k === 'text' && step.text.trim() ? [step.text.trim()] : []));
    if (text.length) return text.join('\n\n');
  }
  return null;
}

export const dashboardUrl = (server: Pick<Server, 'url'>, session?: string): string =>
  `${server.url.replace(/\/+$/, '')}/${session ? `?term=${encodeURIComponent(session)}` : ''}`;

async function tryFor(ports: Pick<Ports, 'after'>, work: () => Promise<unknown>): Promise<void> {
  let cancel = () => {};
  const late = new Promise<void>(resolve => {
    cancel = ports.after(PUSH_OFF_MS, resolve);
  });
  await Promise.race([Promise.resolve().then(work).catch(() => {}), late]);
  cancel();
}

export async function disconnect(
  ports: Pick<Ports, 'secrets' | 'after'> & { kv: TrackedKv },
  connection: Pick<Connection, 'stop'>,
  pushOff: () => Promise<unknown>,
  revoke: () => Promise<unknown>,
): Promise<void> {
  await tryFor(ports, pushOff);
  connection.stop();
  await tryFor(ports, revoke);
  await ports.secrets.write(null);
  ports.kv.wipe();
}
