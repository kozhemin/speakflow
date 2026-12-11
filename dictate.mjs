import { begin, getSession } from './dictation-client.mjs';

let session;
async function cancel() {
  if (session) {
    const { request } = await import('./dictation-client.mjs');
    await request(`/api/sessions/${session.id}`, { cancel: true }).catch(() => {});
  }
  process.exit(130);
}
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
try {
  session = await begin(process.argv.slice(2).join(' ') || 'Надиктуйте текст для терминала');
  console.error(`Speakflow: ${session.url}\nНажмите «Передать агенту», когда закончите. Ctrl+C — отмена.`);
  while (true) {
    const result = await getSession(session.id, 25);
    if (result.status === 'completed') { process.stdout.write(`${result.text}\n`); break; }
    if (result.status === 'cancelled') { console.error('Диктовка отменена.'); process.exitCode = 1; break; }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
