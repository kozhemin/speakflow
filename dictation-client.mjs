import { spawn } from 'node:child_process';

const base = new URL(process.env.SPEAKFLOW_URL || 'http://localhost:3080');
if (!['http:', 'https:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
  throw new Error('SPEAKFLOW_URL должен указывать на локальный сервис (localhost или 127.0.0.1).');
}
export async function request(path, data) {
  try {
    const response = await fetch(new URL(path, base), {
      ...(data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  } catch (error) {
    if (error instanceof TypeError) throw new Error('Speakflow недоступен. Запустите docker compose up -d в папке проекта.');
    throw error;
  }
}
export async function begin(prompt, openBrowser = true) {
  const session = await request('/api/sessions', { prompt });
  session.url = new URL(`/?session=${session.id}`, base).href;
  if (openBrowser) {
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', session.url] : [session.url];
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => { /* URL возвращается вызывающему агенту/CLI. */ });
    child.unref();
  }
  return session;
}
export async function getSession(id, waitSeconds = 0, signal) {
  if (!/^[a-f0-9]{48}$/.test(id)) throw new Error('Некорректный ID сессии.');
  const deadline = Date.now() + Math.min(Math.max(waitSeconds, 0), 25) * 1000;
  while (true) {
    signal?.throwIfAborted();
    const result = await request(`/api/sessions/${id}`);
    if (result.status !== 'pending' || Date.now() >= deadline) return result;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
}
