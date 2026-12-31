import { createApi } from './api';
import type { Ports, Server } from './contract';

export const MAX_CRASHES = 5;
export const MAX_CRASH = 1000;
export const CRASH_WINDOW_MS = 60_000;

export function createCrashes(ports: Pick<Ports, 'http' | 'after' | 'now' | 'secrets'>, ua: string) {
  let screen = 'start';
  let recent: { head: string; at: number }[] = [];

  const send = async (error: unknown) => {
    const { head, text } = textOf(error);
    const at = ports.now();
    recent = recent.filter(one => at - one.at < CRASH_WINDOW_MS);
    if (recent.length >= MAX_CRASHES || recent.some(one => one.head === head)) return;
    recent.push({ head, at });
    const where = screen;
    const server = await ports.secrets.read();
    if (server) await createApi(ports, server).clientLog({ ua, msg: without(text, server).slice(0, MAX_CRASH), where });
  };

  return {
    at(name: string) {
      screen = name;
    },
    report(error: unknown): void {
      void send(error).catch(() => {});
    },
  };
}

function textOf(error: unknown): { head: string; text: string } {
  const { name, message, stack } = (error ?? {}) as Partial<Error>;
  if (typeof message !== 'string') {
    const head = typeof error === 'string' ? error : 'Something that is not an Error was thrown';
    return { head, text: head };
  }
  const head = `${name}: ${message}`;
  if (!stack) return { head, text: head };
  return { head, text: stack.startsWith(head) ? stack : `${head}\n${stack}` };
}

function without(text: string, { url, token }: Pick<Server, 'url' | 'token'>): string {
  const address = url.replace(/\/+$/, '');
  const host = address.replace(/^[a-z]+:\/\//i, '').split('/')[0]!;
  const hidden = [[address, '[server]'], [host, '[server]'], [host.replace(/:\d+$/, ''), '[server]'], [token, '[token]']] as const;
  return hidden.reduce((left, [secret, label]) => (secret ? left.replace(new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), label) : left), text);
}
