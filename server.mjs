import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { transcribe } from './speechkit.mjs';
import { correctTranscript, correctionEnabled, correctionModel } from './openrouter.mjs';

const port = Number(process.env.PORT || 3080);
const homeAssistant = process.env.SPEAKFLOW_HOME_ASSISTANT === '1';
const sessions = new Map();
const ttl = 30 * 60 * 1000;
const apiKey = process.env.YANDEX_API_KEY?.trim();
const iam = process.env.YANDEX_IAM_TOKEN?.trim();
const folder = process.env.YANDEX_FOLDER_ID?.trim();
const configured = Boolean(apiKey || iam);
const configLocation = homeAssistant ? 'настройки дополнения Home Assistant' : '.env';
const configError = !configured ? `Добавьте YANDEX_API_KEY (${homeAssistant ? 'yandex_api_key' : 'ключ'}) в ${configLocation} и перезапустите сервис.`
  : !apiKey && !folder ? `Для пользовательского IAM-токена добавьте YANDEX_FOLDER_ID (${homeAssistant ? 'yandex_folder_id' : 'ID каталога'}) в ${configLocation}.` : null;
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/favicon.png', ['favicon.png', 'image/png']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/pcm-worklet.js', ['pcm-worklet.js', 'text/javascript; charset=utf-8']],
  ['/dictionary.js', ['dictionary.js', 'text/javascript; charset=utf-8']],
]);

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function body(req, limit = 800_000) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('Слишком большой запрос.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

setInterval(() => {
  for (const [id, session] of sessions) if (session.expiresAt < Date.now()) sessions.delete(id);
}, 60_000).unref();

let recognizing = false;
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors ${homeAssistant ? "'self'" : "'none'"}; base-uri 'none'; form-action 'none'`);
  try {
    const url = new URL(req.url, 'http://localhost');
    // Watchdog Supervisor и Docker healthcheck получают только статус процесса.
    if (homeAssistant && req.method === 'GET' && url.pathname === '/api/watchdog') {
      return json(res, 200, { ok: true });
    }
    // Локальный сервис не принимает запросы с чужих сайтов, включая DNS rebinding.
    const host = new URL(`http://${req.headers.host || 'invalid'}`);
    if (homeAssistant) {
      // Заголовки прокси доверяем только реальному соединению с Ingress Supervisor.
      const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '');
      if (peer !== '172.30.32.2') return json(res, 403, { error: 'Доступ разрешён только через Home Assistant Ingress.' });
    } else if (!['localhost', '127.0.0.1', '[::1]'].includes(host.hostname) || host.port !== String(port)) {
      return json(res, 403, { error: 'Разрешён только локальный доступ.' });
    }
    if (!homeAssistant && req.headers.origin && req.headers.origin !== host.origin) {
      return json(res, 403, { error: 'Запрос с другого сайта запрещён.' });
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return json(res, 200, { ok: true, configured: !configError, message: configError, apiVersion: 'v3', punctuation: true, correction: { enabled: correctionEnabled, model: correctionModel } });
    }
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      if (configError) return json(res, 503, { error: configError });
      if (recognizing) return json(res, 429, { error: 'Сервис уже распознаёт другой фрагмент. Повторите отправку.' });
      if (req.headers['content-type'] !== 'application/octet-stream') return json(res, 415, { error: 'Ожидается PCM-аудио.' });
      recognizing = true;
      try {
        const audio = await body(req);
        if (!audio.length || audio.length % 2) return json(res, 400, { error: 'Пустое или повреждённое аудио.' });
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableEnded) controller.abort(); };
        res.once('close', disconnected);
        try {
          const rawText = await transcribe(audio, { apiKey, iam, folder, signal: controller.signal });
          const result = await correctTranscript(rawText, controller.signal);
          return json(res, 200, { ...result, rawText });
        } finally { res.removeListener('close', disconnected); }
      } finally { recognizing = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      if (sessions.size >= 100) return json(res, 429, { error: 'Слишком много сессий. Подождите завершения старых.' });
      const { prompt = 'Надиктуйте сообщение для агента' } = JSON.parse((await body(req, 8000)).toString());
      if (typeof prompt !== 'string' || prompt.length > 2000) return json(res, 400, { error: 'Слишком длинное описание.' });
      const id = randomBytes(24).toString('hex');
      const expiresAt = Date.now() + ttl;
      sessions.set(id, { status: 'pending', prompt, text: '', expiresAt });
      return json(res, 201, { id, expiresAt, url: homeAssistant ? `./?session=${id}` : `${host.origin}/?session=${id}` });
    }
    const match = url.pathname.match(/^\/api\/sessions\/([a-f0-9]{48})$/);
    if (match) {
      const session = sessions.get(match[1]);
      if (!session || session.expiresAt < Date.now()) return json(res, 404, { error: 'Сессия истекла или сервис был перезапущен. Создайте новую.' });
      if (req.method === 'GET') return json(res, 200, session);
      if (req.method === 'POST') {
        if (session.status !== 'pending') return json(res, 409, { error: 'Сессия уже завершена.' });
        const data = JSON.parse((await body(req, 200_000)).toString());
        if (data.cancel === true) session.status = 'cancelled';
        else {
          if (typeof data.text !== 'string' || !data.text.trim()) return json(res, 400, { error: 'Сначала надиктуйте или введите текст.' });
          session.text = data.text.trim();
          session.status = 'completed';
        }
        return json(res, 200, { status: session.status });
      }
    }
    if (req.method === 'GET' && files.has(url.pathname)) {
      const [file, type] = files.get(url.pathname);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return res.end(await readFile(new URL(`./public/${file}`, import.meta.url)));
    }
    json(res, 404, { error: 'Не найдено.' });
  } catch (error) {
    if (!res.headersSent) json(res, error.status || (error instanceof SyntaxError ? 400 : 502), { error: error.status ? error.message : 'Не удалось обработать запрос. Проверьте соединение и повторите отправку.' });
    else res.end();
  }
});
server.requestTimeout = 60_000;
server.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`Speakflow: http://localhost:${port} · SpeechKit: ${configError ? 'ожидает настройки' : 'настроен'}`);
});
