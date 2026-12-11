import { DEFAULT_DICTIONARY, PREVIOUS_DEFAULT_DICTIONARY, LAST_DEFAULT_DICTIONARY, parseDictionary } from './dictionary.js';

const $ = (id) => document.getElementById(id);
const editor = $('transcript');
const record = $('record');
const sessionId = new URL(location.href).searchParams.get('session');
const draftKey = sessionId ? `speakflow-session-${sessionId}` : 'speakflow-draft';
let stream, context, processor, source, mute, timer, stopped;
let recording = false, starting = false, stopping = false, processing = false, failed = false;
let configured = false, sessionOpen = !sessionId, began = 0;
const queue = [];
$('open-settings').onclick = () => $('settings-dialog').showModal();
$('close-settings').onclick = () => $('settings-dialog').close();
$('billing-summary').onclick = () => {
  $('billing-settings').open = true;
  $('settings-dialog').showModal();
  $('billing-settings').scrollIntoView({ block: 'nearest' });
};
// Оценка живёт только в памяти этой вкладки и не обращается к Billing API.
let sessionRecordedMs = 0;
let sessionBillingUnits = 0;
let sessionRecognizedWords = 0;
const defaultPrice = 0.1626; // ₽ за 15 секунд, тариф потокового распознавания.
function pricePerUnit() {
  const value = Number($('session-price').value);
  return Number.isFinite(value) && value >= 0 ? value : defaultPrice;
}
function updateSessionEstimate() {
  const activeMs = recording ? Math.max(0, Date.now() - began) : 0;
  const seconds = Math.floor((sessionRecordedMs + activeMs) / 1000);
  const duration = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  const units = sessionBillingUnits + (activeMs > 0 ? Math.ceil(activeMs / 15000) : 0);
  const cost = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(units * pricePerUnit());
  $('billing-summary').textContent = `≈ ${cost}`;
  $('billing-summary').title = `Оценка за эту сессию: ${duration} записи. Сбрасывается при обновлении страницы.`;
  $('session-duration').textContent = duration;
  $('session-cost').textContent = `≈ ${cost}`;
  $('session-words').textContent = String(sessionRecognizedWords);
}
$('session-price').addEventListener('input', updateSessionEstimate);
$('settings-dialog').addEventListener('click', (event) => {
  if (event.target !== $('settings-dialog')) return;
  const bounds = event.target.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.target.close();
});
let dictionaryText = DEFAULT_DICTIONARY;
let dictionaryEnabled = true;
try {
  dictionaryText = localStorage.getItem('speakflow-dictionary') ?? DEFAULT_DICTIONARY;
  dictionaryEnabled = localStorage.getItem('speakflow-dictionary-enabled') !== 'false';
} catch { /* Настройки доступны в текущей вкладке. */ }
// Обновляем только прежний стандартный словарь, не меняя пользовательские записи.
if ([PREVIOUS_DEFAULT_DICTIONARY, LAST_DEFAULT_DICTIONARY].includes(dictionaryText)) dictionaryText = DEFAULT_DICTIONARY;
let replaceTerms;
try { replaceTerms = parseDictionary(dictionaryText); }
catch { dictionaryText = DEFAULT_DICTIONARY; replaceTerms = parseDictionary(dictionaryText); }
$('dictionary-text').value = dictionaryText;
$('dictionary-enabled').checked = dictionaryEnabled;
function saveDictionary(reset = false) {
  try {
    const text = reset ? DEFAULT_DICTIONARY : $('dictionary-text').value;
    const compiled = parseDictionary(text);
    replaceTerms = compiled;
    dictionaryText = text;
    $('dictionary-text').value = text;
    try {
      localStorage.setItem('speakflow-dictionary', text);
      $('dictionary-status').textContent = 'Словарь сохранён. Применяется к новым фрагментам.';
    } catch { $('dictionary-status').textContent = 'Применено в этой вкладке. Браузер не разрешил постоянное сохранение.'; }
  } catch (error) { $('dictionary-status').textContent = error.message; }
}
$('dictionary-save').onclick = () => saveDictionary();
$('dictionary-reset').onclick = () => saveDictionary(true);
$('dictionary-apply').onclick = () => {
  try {
    // Явная команда использует содержимое поля, включая ещё не сохранённые правки.
    const correct = parseDictionary($('dictionary-text').value);
    const previous = editor.value;
    const corrected = correct(previous);
    if (corrected === previous) {
      $('dictionary-status').textContent = 'Совпадений нет. Добавьте точное написание из расшифровки слева от =>.';
      return;
    }
    editor.value = corrected;
    persist();
    notice('Словарь применён к тексту.');
    const undo = document.createElement('button');
    undo.textContent = 'Отменить исправления';
    undo.onclick = () => {
      if (editor.value !== corrected) { notice('Текст уже изменён. Чтобы не потерять правки, автоматическая отмена недоступна.'); return; }
      editor.value = previous;
      persist();
      notice();
    };
    $('notice').append(undo);
    $('dictionary-status').textContent = 'Текст исправлен. Для будущих записей сохраните изменения словаря.';
  } catch (error) { $('dictionary-status').textContent = error.message; }
};
$('dictionary-text').addEventListener('input', () => { $('dictionary-status').textContent = 'Есть несохранённые изменения.'; });
$('dictionary-enabled').onchange = () => {
  dictionaryEnabled = $('dictionary-enabled').checked;
  try { localStorage.setItem('speakflow-dictionary-enabled', String(dictionaryEnabled)); } catch { /* optional storage */ }
  $('dictionary-status').textContent = dictionaryEnabled ? 'Замены включены для новых фрагментов.' : 'Замены отключены для новых фрагментов.';
};

function notice(message = '', retry = false) {
  $('notice').replaceChildren(document.createTextNode(message));
  $('notice').hidden = !message;
  if (retry) {
    const button = document.createElement('button');
    button.textContent = 'Повторить отправку';
    button.onclick = () => { failed = false; notice(); drain(); };
    $('notice').append(button);
  }
}
function persist() {
  const text = editor.value;
  $('count').textContent = `${text.trim() ? text.trim().split(/\s+/u).length : 0} слов · ${text.length} символов`;
  $('copy').disabled = !text.trim();
  $('download').disabled = !text.trim();
  try { localStorage.setItem(draftKey, text); } catch { /* Текст остаётся в текущем окне. */ }
  update();
}
function update() {
  record.disabled = starting || stopping || !configured || failed || !sessionOpen;
  record.classList.toggle('recording', recording);
  record.setAttribute('aria-label', recording ? 'Остановить запись' : 'Начать запись');
  $('wave').classList.toggle('active', recording);
  $('record-title').textContent = starting ? 'Включаем микрофон…' : recording ? 'Остановить запись' : processing || queue.length ? 'Распознаём речь…' : 'Начать запись';
  $('record-state').textContent = failed ? 'Отправка приостановлена' : recording ? 'Идёт запись · текст каждые 15 сек.' : processing ? 'Обрабатываем фрагменты' : 'Микрофон выключен';
  $('send-agent').disabled = !sessionOpen || !editor.value.trim() || recording || starting || stopping || processing || queue.length > 0;
  $('clear').disabled = recording || starting || stopping || processing || queue.length > 0 || !editor.value;
  $('dictionary-apply').disabled = recording || starting || stopping || processing || queue.length > 0 || !editor.value;
}
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(55_000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Ошибка соединения с сервисом.');
  return data;
}
async function health() {
  try {
    const data = await api('./api/health');
    configured = data.configured;
    $('connection').textContent = configured ? (data.correction?.enabled ? 'SpeechKit + LLM' : 'SpeechKit') : 'Нужен API-ключ';
    $('connection').title = configured ? `API ${data.apiVersion || '?'} · ${data.punctuation ? 'пунктуация включена' : 'без пунктуации'}${data.correction?.enabled ? ` · ${data.correction.model}` : ''}` : data.message || '';
    $('connection').classList.toggle('ready', configured);
    if (!configured && !recording && !failed) notice(data.message);
    else if (configured && !failed && $('notice').textContent.includes('.env')) notice();
  } catch {
    configured = false;
    $('connection').textContent = 'Сервис недоступен';
  }
  update();
}
async function drain() {
  if (processing || failed) return;
  processing = true;
  update();
  try {
    while (queue.length) {
      const { audio, correct } = queue[0];
      const result = await api('./api/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: audio });
      const text = correct(result.text);
      const rawText = result.rawText ?? result.text;
      $('recognition-source').textContent = rawText || 'Речь не распознана.';
      $('recognition-llm').textContent = result.text || 'Речь не распознана.';
      const correction = result.correction;
      $('recognition-status').textContent = correction?.status === 'completed'
        ? `Коррекция: ${correction.model} · ${(correction.durationMs / 1000).toFixed(1)} с`
        : correction?.status === 'fallback' ? `${correction.message} Сохранён текст SpeechKit.` : 'LLM-коррекция отключена или фрагмент пустой.';
      $('recognition-corrected').textContent = text || 'Речь не распознана.';
      $('recognition-comparison').hidden = false;
      queue.shift();
      $('recognition-undo').hidden = true;
      if (text.trim()) {
        sessionRecognizedWords += text.trim().split(/\s+/u).length;
        updateSessionEstimate();
        const previous = editor.value;
        const separator = previous && !/\s$/.test(previous) ? ' ' : '';
        editor.value += `${separator}${text.trim()}`;
        const inserted = editor.value;
        if (correction?.status === 'completed' && text !== correct(rawText)) {
          $('recognition-undo').hidden = false;
          $('recognition-undo').onclick = () => {
            if (editor.value !== inserted) return notice('Текст уже изменён. Исходный фрагмент доступен в настройках.');
            editor.value = previous + separator + correct(rawText).trim();
            persist();
            $('recognition-undo').hidden = true;
            notice('LLM-коррекция последнего фрагмента отменена.');
          };
        }
        persist();
        editor.scrollTop = editor.scrollHeight;
      }
    }
  } catch (error) {
    failed = true;
    notice(`${error.message} Неотправленное аудио сохранено в памяти этой вкладки. Не закрывайте её.`, true);
    if (recording) await stop();
  } finally { processing = false; update(); }
}
function enqueue(audio) {
  if (!audio.byteLength) return;
  // Фрагмент использует настройки, действовавшие в момент его записи.
  queue.push({ audio, correct: dictionaryEnabled ? replaceTerms : (text) => text });
  if (queue.length >= 8 && recording) {
    notice('Распознавание отстаёт от записи. Запись остановлена; дождитесь обработки фрагментов.');
    void stop();
  }
  void drain();
}
async function cleanup() {
  clearInterval(timer);
  stream?.getTracks().forEach((track) => track.stop());
  processor?.disconnect();
  source?.disconnect();
  mute?.disconnect();
  if (context && context.state !== 'closed') await context.close();
  stream = context = processor = source = mute = undefined;
}
async function stop() {
  if (!recording || stopping) return;
  const elapsed = Math.max(0, Date.now() - began);
  sessionRecordedMs += elapsed;
  sessionBillingUnits += elapsed > 0 ? Math.ceil(elapsed / 15000) : 0;
  recording = false;
  updateSessionEstimate();
  stopping = true;
  update();
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Не удалось завершить запись. Последний фрагмент мог не сохраниться.')), 5000);
      stopped = () => { clearTimeout(timeout); resolve(); };
      processor.port.postMessage('stop');
    });
  } catch (error) { notice(error.message); }
  finally { await cleanup(); stopping = false; update(); }
}
async function start() {
  if (starting || stopping || recording) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) return notice('Микрофон требует HTTPS с доверенным сертификатом или localhost. Для Home Assistant настройте отдельное окно в настройках SpeakFlow или откройте сам Home Assistant по HTTPS.');
  starting = true;
  update();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
    context = new AudioContext();
    if (context.sampleRate < 16000) throw new Error('Микрофон не поддерживает частоту 16 kHz. Выберите другое устройство.');
    await context.audioWorklet.addModule('./pcm-worklet.js');
    source = context.createMediaStreamSource(stream);
    processor = new AudioWorkletNode(context, 'pcm-recorder', { channelCount: 1, channelCountMode: 'explicit' });
    processor.port.onmessage = ({ data }) => {
      if (data.audio) enqueue(data.audio);
      if (data.stopped) stopped?.();
    };
    processor.onprocessorerror = () => { notice('Обработка микрофона прервалась. Начните новую запись.'); void stop(); };
    // Нулевой gain поддерживает обработку графа, не воспроизводя микрофон в колонках.
    mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor).connect(mute).connect(context.destination);
    await context.resume();
    began = Date.now();
    recording = true;
    updateSessionEstimate();
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (recording) { notice('Микрофон отключён. Завершаем запись.'); void stop(); } });
    context.onstatechange = () => { if (recording && context?.state === 'suspended') { notice('Браузер приостановил микрофон. Завершаем запись.'); void stop(); } };
    $('timer').textContent = '00:00';
    timer = setInterval(() => {
      updateSessionEstimate();
      const seconds = Math.floor((Date.now() - began) / 1000);
      $('timer').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }, 500);
    notice();
  } catch (error) {
    await cleanup();
    notice(error.name === 'NotAllowedError' ? 'Разрешите доступ к микрофону в настройках браузера и нажмите запись снова.' : error.name === 'NotFoundError' ? 'Микрофон не найден. Подключите устройство и повторите.' : error.message);
  } finally { starting = false; update(); }
}
record.onclick = () => recording ? stop() : start();
editor.addEventListener('input', persist);
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(editor.value);
    $('copy').textContent = 'Скопировано ✓';
    setTimeout(() => { $('copy').textContent = 'Копировать'; }, 1800);
  } catch { editor.focus(); editor.select(); notice('Браузер не разрешил копирование. Текст выделен — нажмите ⌘C или Ctrl+C.'); }
};
$('clear').onclick = () => {
  const previous = editor.value;
  editor.value = '';
  persist();
  notice('Текст очищен.');
  const undo = document.createElement('button');
  undo.textContent = 'Вернуть текст';
  undo.onclick = () => { editor.value = previous + (editor.value ? `\n${editor.value}` : ''); persist(); notice(); };
  $('notice').append(undo);
};
$('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([editor.value], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `speakflow-${new Date().toISOString().slice(0, 10)}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
async function finishSession(cancel = false) {
  try {
    if (cancel && (recording || starting || stopping || processing || queue.length)) {
      notice('Сначала остановите запись и дождитесь обработки фрагментов.');
      return;
    }
    await api(`./api/sessions/${sessionId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cancel ? { cancel: true } : { text: editor.value }) });
    sessionOpen = false;
    $('send-agent').disabled = $('cancel-agent').disabled = true;
    notice(cancel ? 'Запрос агента отменён.' : 'Текст передан агенту. Эту вкладку можно закрыть.');
    try { localStorage.removeItem(draftKey); } catch { /* optional storage */ }
    update();
  } catch (error) { notice(error.message); }
}
$('send-agent').onclick = () => finishSession();
$('cancel-agent').onclick = () => finishSession(true);
window.addEventListener('beforeunload', (event) => {
  if (recording || starting || stopping || processing || queue.length) { event.preventDefault(); event.returnValue = ''; }
});
try { editor.value = localStorage.getItem(draftKey) || ''; } catch { /* optional storage */ }
persist();
if (sessionId) {
  $('agent-panel').hidden = false;
  try {
    const data = await api(`./api/sessions/${sessionId}`);
    sessionOpen = data.status === 'pending';
    $('agent-prompt').textContent = data.prompt;
    if (!sessionOpen) { editor.value = data.text; persist(); notice('Эта сессия уже завершена. Для новой диктовки откройте главную страницу.'); }
  } catch (error) { sessionOpen = false; notice(error.message); }
  update();
}
try {
  const setup = await api('./api/standalone');
  $('standalone-setup').hidden = false;
  $('standalone-status').textContent = setup.enabled
    ? `Отдельный адрес: ${setup.url}. Окно открывается без меню Home Assistant.`
    : 'В конфигурации приложения Home Assistant включите standalone_enabled, задайте standalone_password (не менее 12 символов) и перезапустите SpeakFlow. Имя standalone_hostname по умолчанию — homeassistant.local.';
  $('standalone-links').hidden = !setup.enabled;
  if (setup.enabled) {
    $('standalone-open').href = setup.url;
    $('standalone-fingerprint').textContent = `Отпечаток SHA-256: ${setup.fingerprint}. Действителен до: ${setup.validTo}.`;
  }
} catch { /* Отдельный вход настраивается только в Home Assistant. */ }
await health();
setInterval(health, 10_000);
updateSessionEstimate();
