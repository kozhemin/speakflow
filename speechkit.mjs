import grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { fileURLToPath } from 'node:url';

const definition = loadSync(fileURLToPath(new URL('./speechkit.proto', import.meta.url)), {
  longs: String, defaults: true, oneofs: true,
});
const { Recognizer } = grpc.loadPackageDefinition(definition).speechkit.stt.v3;
const client = new Recognizer('stt.api.cloud.yandex.net:443', grpc.credentials.createSsl(), {
  'grpc.enable_retries': 0,
});

function publicError(error) {
  const messages = {
    [grpc.status.UNAUTHENTICATED]: 'Яндекс отклонил ключ или токен. Проверьте .env и срок действия.',
    [grpc.status.PERMISSION_DENIED]: 'Нет доступа к SpeechKit. Проверьте роль, область действия ключа и платёжный аккаунт.',
    [grpc.status.RESOURCE_EXHAUSTED]: 'Достигнут лимит SpeechKit. Подождите и повторите отправку.',
    [grpc.status.DEADLINE_EXCEEDED]: 'SpeechKit не успел ответить. Повторите отправку позже.',
    [grpc.status.UNAVAILABLE]: 'SpeechKit временно недоступен. Проверьте соединение и повторите отправку.',
    [grpc.status.INVALID_ARGUMENT]: 'SpeechKit отклонил формат или настройки распознавания API v3.',
    [grpc.status.CANCELLED]: 'Распознавание отменено.',
  };
  return Object.assign(new Error(messages[error.code] || 'Ошибка распознавания SpeechKit API v3. Повторите отправку позже.'), { status: 502 });
}

export function transcribe(audio, { apiKey, iam, folder, signal }) {
  return new Promise((resolve, reject) => {
    const metadata = new grpc.Metadata();
    metadata.set('authorization', apiKey ? `Api-Key ${apiKey}` : `Bearer ${iam}`);
    if (!apiKey && folder) metadata.set('x-folder-id', folder);
    const call = client.recognizeStreaming(metadata, { deadline: Date.now() + 45_000 });
    const finals = new Map();
    const refined = new Set();
    const cancel = () => call.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    call.on('data', (response) => {
      if (response.event === 'final') {
        const index = response.audioCursors?.finalIndex;
        if (index !== undefined && !refined.has(index)) finals.set(index, response.final.alternatives[0]?.text || '');
      }
      if (response.event === 'finalRefinement' && response.finalRefinement.normalizedText) {
        const { finalIndex, normalizedText } = response.finalRefinement;
        finals.set(finalIndex, normalizedText.alternatives[0]?.text || '');
        refined.add(finalIndex);
      }
    });
    call.on('error', (error) => {
      signal?.removeEventListener('abort', cancel);
      reject(publicError(error));
    });
    call.on('end', () => {
      signal?.removeEventListener('abort', cancel);
      const text = [...finals.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([, text]) => text.trim()).filter(Boolean).join(' ');
      resolve(text);
    });
    if (signal?.aborted) { call.cancel(); return; }
    call.write({ sessionOptions: { recognitionModel: {
      model: 'general',
      audioFormat: { rawAudio: { audioEncoding: 1, sampleRateHertz: 16000, audioChannelCount: 1 } },
      textNormalization: { textNormalization: 1, literatureText: true, profanityFilter: false },
      languageRestriction: { restrictionType: 1, languageCode: ['ru-RU'] },
      // Аудиофрагмент уже записан, поэтому отправляем его без задержек.
      audioProcessingType: 2,
    } } });
    for (let offset = 0; offset < audio.length; offset += 4000) {
      call.write({ chunk: { data: audio.subarray(offset, offset + 4000) } });
    }
    call.end();
  });
}
