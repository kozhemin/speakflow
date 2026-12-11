import { readFile } from 'node:fs/promises';
import { initializeStandalone } from './standalone.mjs';

// Supervisor хранит настройки в /data; читаем их до отказа от root.
if (process.env.SPEAKFLOW_HOME_ASSISTANT === '1') {
  try {
    const options = JSON.parse(await readFile('/data/options.json', 'utf8'));
    const names = {
      yandex_api_key: 'YANDEX_API_KEY',
      yandex_iam_token: 'YANDEX_IAM_TOKEN',
      yandex_folder_id: 'YANDEX_FOLDER_ID',
      openrouter_api_key: 'OPENROUTER_API_KEY',
      openrouter_model: 'OPENROUTER_MODEL',
    };
    for (const [option, variable] of Object.entries(names)) {
      if (typeof options[option] !== 'string') throw new Error('Invalid option');
      process.env[variable] = options[option];
    }
    await initializeStandalone(options);
  } catch (error) {
    if (error.message.startsWith('standalone_')) console.error(error.message);
    console.error('Не удалось прочитать настройки Home Assistant из /data/options.json. Проверьте конфигурацию дополнения.');
    process.exit(1);
  }
}

if (process.getuid?.() === 0) {
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
}
await import('./server.mjs');
