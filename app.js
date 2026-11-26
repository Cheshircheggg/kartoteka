import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/fflate.js';

// ================= helpers =================
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = s => h(s).replace(/\n/g, '<br>');
const uid = () => crypto.randomUUID();
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const parseD = s => new Date(s + 'T00:00');
const fmtD = s => s ? s.split('-').reverse().join('.') : '';
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
const toMin = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
const fromMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const dur = ms => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
const mb = n => (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' МБ';
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const STATUS = { active: 'Активен', pause: 'Пауза', done: 'Завершён' };
const KIND = { text: '📝 Текст', audio: '🎧 Аудио', image: '🖼 Фото', pdf: '📄 PDF', other: '📎 Файл' };
const AUDIO_EXT = /\.(webm|ogg|oga|opus|m4a|mp3|wav|aac|flac)$/i; // голосовые из мессенджеров часто приходят с типом video/* или без типа
const kindOf = (m, name = '') => m.startsWith('audio/') || AUDIO_EXT.test(name) ? 'audio' : m.startsWith('image/') ? 'image' : m === 'application/pdf' ? 'pdf' : m.startsWith('text/') ? 'text' : 'other';

function toast(msg, ms = 2500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms);
}
window.addEventListener('unhandledrejection', e => alert('Ошибка: ' + (e.reason?.message || e.reason)));

// ================= storage (IndexedDB) =================
const STORES = ['clients', 'sessions', 'files', 'appts', 'meta'];
let dbp;
const db = () => dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open('kartoteka', 1);
  r.onupgradeneeded = () => STORES.forEach(s => r.result.createObjectStore(s, { keyPath: 'id' }));
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(stores, fn) {
  const t = (await db()).transaction(stores, 'readwrite');
  fn(t);
  return new Promise((res, rej) => { t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
}
const getAll = async s => new Promise(async (res, rej) => {
  const r = (await db()).transaction(s).objectStore(s).getAll();
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});

const S = { clients: new Map(), sessions: new Map(), files: new Map(), appts: new Map(), set: {} };
const DEF = { id: 'settings', lockMin: 3, dayStart: 8, dayEnd: 22, defDur: 50, remindDays: 14, model: 'base', lastExport: 0, pinHash: '', pinSalt: '' };

async function load() {
  for (const s of ['clients', 'sessions', 'files', 'appts']) { S[s].clear(); (await getAll(s)).forEach(r => S[s].set(r.id, r)); }
  S.set = { ...DEF, ...(await getAll('meta')).find(r => r.id === 'settings') };
}
async function save(store, rec) {
  rec.updatedAt = Date.now();
  await tx(store, t => t.objectStore(store).put(rec));
  S[store].set(rec.id, rec);
  return rec;
}
async function del(store, ids) {
  ids = [].concat(ids);
  await tx(store, t => ids.forEach(id => t.objectStore(store).delete(id)));
  ids.forEach(id => S[store].delete(id));
}
const saveSet = () => tx('meta', t => t.objectStore('meta').put(S.set));

// ================= queries =================
const all = s => [...S[s].values()];
const sessionsOf = cid => all('sessions').filter(x => x.clientId === cid)
  .sort((a, b) => b.date.localeCompare(a.date) || b.num - a.num);
const filesOf = cid => all('files').filter(x => x.clientId === cid).sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
const clientName = id => S.clients.get(id)?.name || '—';

function occurs(a, d) {
  if (a.exceptions?.includes(d)) return false;
  if (a.date === d) return true;
  return !!a.weekly && d > a.date && (!a.until || d < a.until) && parseD(d).getDay() === parseD(a.date).getDay();
}
const apptsOn = d => all('appts').filter(a => occurs(a, d)).sort((a, b) => a.time.localeCompare(b.time));
function nextAppt(cid) {
  const now = new Date(), nowM = now.getHours() * 60 + now.getMinutes();
  for (let i = 0, d = today(); i < 120; i++, d = addDays(d, 1)) {
    const a = apptsOn(d).find(a => a.clientId === cid && (i > 0 || toMin(a.time) >= nowM));
    if (a) return { d, a };
  }
}
const needBackup = () => S.clients.size > 0 && Date.now() - S.set.lastExport > S.set.remindDays * 864e5;

// ================= modal =================
function modal(html, { sticky = false } = {}) {
  const m = $('#modal'); $('.sheet', m).innerHTML = html; m.hidden = false; m.dataset.sticky = sticky ? 1 : '';
  return $('.sheet', m);
}
const closeModal = () => { $('#modal').hidden = true; $('#modal .sheet').innerHTML = ''; };
$('#modal').addEventListener('click', e => {
  if (e.target.id === 'modal' && !e.currentTarget.dataset.sticky) closeModal();
  if (e.target.closest('[data-close]')) closeModal();
});

// ================= router =================
const ui = { q: '', st: 'active', kind: 'all' };
let urls = [];
const url = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const [view, a, b, c] = location.hash.slice(2).split('/');
  const V = { clients: vClients, 'client-new': () => vClientForm(), client: () => b === 'edit' ? vClientForm(a) : vClient(a, b),
    session: () => vSession(a), 'session-new': () => vSession(null, a, b), schedule: () => vSchedule(a), settings: vSettings }[view];
  if (!V) return location.replace('#/clients');
  const out = V();
  if (!out) return location.replace('#/clients');
  $('#app').innerHTML = out.html;
  $$('#nav a').forEach(n => n.classList.toggle('on', n.dataset.nav === ({ client: 'clients', 'client-new': 'clients', session: 'clients', 'session-new': 'clients' }[view] || view)));
  out.mount?.($('#app'));
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) location.hash = g.dataset.go;
});
const back = () => history.length > 1 ? history.back() : (location.hash = '#/clients');

// ================= clients list =================
function haystack(c) {
  const parts = [c.name, c.request, c.contact, (c.tags || []).join(' ')];
  sessionsOf(c.id).forEach(s => parts.push(s.worked, s.methods, s.newRequest, s.homework, s.note));
  filesOf(c.id).forEach(f => parts.push(f.caption, f.text, f.transcript));
  return parts.join(' ').toLowerCase();
}
function vClients() {
  const banner = needBackup() ? `<div class="banner">Давно не сохраняли копию базы<button data-go="#/settings">Сохранить</button></div>` : '';
  return {
    html: `<header><h1>Клиенты</h1></header>${banner}
      <input id="q" type="search" placeholder="Поиск: имя, запрос, метка, текст…" value="${h(ui.q)}">
      <div class="chips">${Object.entries({ active: 'Активные', pause: 'Пауза', done: 'Завершённые', all: 'Все' })
        .map(([k, v]) => `<button class="chip ${ui.st === k ? 'on' : ''}" data-st="${k}">${v}</button>`).join('')}</div>
      <div id="list"></div><button class="fab" data-go="#/client-new" aria-label="Новый клиент">+</button>`,
    mount(r) {
      const list = () => {
        const q = ui.q.trim().toLowerCase();
        const cs = all('clients').filter(c => (ui.st === 'all' || c.status === ui.st) && (!q || haystack(c).includes(q)))
          .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
        $('#list', r).innerHTML = cs.length ? cs.map(c => {
          const ss = sessionsOf(c.id);
          return `<button class="card row-card" data-go="#/client/${c.id}">
            <div><b>${h(c.name)}</b> <span class="muted">${[c.age, c.gender].filter(Boolean).map(h).join(', ')}</span>
            <div class="muted small">${h(c.request)}</div></div>
            <div class="muted small right">${ss.length ? `${fmtD(ss[0].date)}<br>${ss.length} сес.` : 'нет сессий'}</div></button>`;
        }).join('') : `<p class="empty">${S.clients.size ? 'Никого не нашлось' : 'Пока нет клиентов. Нажмите «+», чтобы добавить.'}</p>`;
      };
      list();
      $('#q', r).oninput = e => { ui.q = e.target.value; list(); };
      $$('[data-st]', r).forEach(b => b.onclick = () => { ui.st = b.dataset.st; render(); });
    },
  };
}

// ================= client form =================
function vClientForm(id) {
  const c = id ? S.clients.get(id) : { name: '', age: '', gender: '', contact: '', start: today(), status: 'active', request: '', tags: [] };
  if (!c) return;
  return {
    html: `<header><button class="back" data-back>‹</button><h1>${id ? 'Изменить' : 'Новый клиент'}</h1></header>
      <form id="f" class="form">
        <label>Имя<input name="name" required value="${h(c.name)}" autocomplete="off"></label>
        <div class="two"><label>Возраст<input name="age" type="number" min="0" max="120" value="${h(c.age)}"></label>
        <label>Пол<select name="gender">${['', 'Ж', 'М', 'другое'].map(g => `<option ${c.gender === g ? 'selected' : ''}>${g}</option>`).join('')}</select></label></div>
        <label>Контакт<input name="contact" value="${h(c.contact)}" placeholder="телефон, ник"></label>
        <div class="two"><label>Первая встреча<input name="start" type="date" required value="${h(c.start)}"></label>
        <label>Статус<select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${c.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <label>Запрос<textarea name="request" rows="3" required placeholder="коротко, фразами">${h(c.request)}</textarea></label>
        <label>Метки<input name="tags" value="${h((c.tags || []).join(', '))}" placeholder="через запятую: тревога, онлайн"></label>
        <button class="primary">Сохранить</button>
        ${id ? '<button type="button" class="danger" id="del">Удалить клиента</button>' : ''}
      </form>`,
    mount(r) {
      $('[data-back]', r).onclick = back;
      $('#f', r).onsubmit = async e => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        const rec = { ...c, ...f, id: c.id || uid(), name: f.name.trim(), tags: f.tags.split(',').map(t => t.trim()).filter(Boolean) };
        await save('clients', rec);
        location.replace(`#/client/${rec.id}`);
      };
      $('#del', r)?.addEventListener('click', async () => {
        if (!confirm(`Удалить «${c.name}» вместе со всеми сессиями, материалами и записями в расписании?\nОтменить будет нельзя.`)) return;
        await del('sessions', sessionsOf(id).map(x => x.id));
        await del('files', filesOf(id).map(x => x.id));
        await del('appts', all('appts').filter(a => a.clientId === id).map(a => a.id));
        await del('clients', id);
        location.replace('#/clients');
      });
    },
  };
}

// ================= client card =================
function vClient(id, tab = 'sessions') {
  const c = S.clients.get(id); if (!c) return;
  const ss = sessionsOf(id), fs = filesOf(id), na = nextAppt(id);
  const tabs = { sessions: `Ведение (${ss.length})`, requests: 'Запросы', files: `Материалы (${fs.length})` };
  let body = '';
  if (tab === 'sessions') body = ss.length ? ss.map(s => `<button class="card" data-go="#/session/${s.id}">
      <div class="muted small">№${h(s.num)} · ${fmtD(s.date)}</div>
      ${s.worked ? `<div>${nl(s.worked)}</div>` : ''}
      ${s.methods ? `<div class="small"><span class="muted">Методики:</span> ${h(s.methods)}</div>` : ''}
      ${s.newRequest ? `<div class="small new-req">Новый запрос: ${h(s.newRequest)}</div>` : ''}
      ${s.homework ? `<div class="small"><span class="muted">ДЗ:</span> ${h(s.homework)}</div>` : ''}
      ${s.note ? `<div class="small muted">${nl(s.note)}</div>` : ''}</button>`).join('') : '<p class="empty">Сессий пока нет</p>';
  if (tab === 'requests') body = `<div class="card"><div class="muted small">${fmtD(c.start)} · первичный</div><div>${nl(c.request)}</div></div>` +
    ss.filter(s => s.newRequest).reverse().map(s => `<div class="card"><div class="muted small">${fmtD(s.date)} · сессия №${h(s.num)}</div><div>${h(s.newRequest)}</div></div>`).join('');
  if (tab === 'files') {
    const list = fs.filter(f => ui.kind === 'all' || f.kind === ui.kind);
    body = `<div class="chips">${Object.entries({ all: 'Все', ...KIND }).filter(([k]) => k === 'all' || fs.some(f => f.kind === k))
      .map(([k, v]) => `<button class="chip ${ui.kind === k ? 'on' : ''}" data-kind="${k}">${v}</button>`).join('')}</div>` +
      (list.length ? list.map(fileItem).join('') : '<p class="empty">Материалов пока нет</p>');
  }
  return {
    html: `<header><button class="back" data-go="#/clients">‹</button><h1>${h(c.name)}</h1><button class="icon" data-go="#/client/${id}/edit" aria-label="Изменить">✎</button></header>
      <div class="card info">
        <div>${[c.age && c.age + ' лет', c.gender].filter(Boolean).map(h).join(', ')} <span class="badge ${c.status}">${STATUS[c.status]}</span></div>
        ${c.contact ? `<div class="small">${h(c.contact)}</div>` : ''}
        <div class="small muted">с ${fmtD(c.start)}${(c.tags || []).map(t => ` · <span class="tag">${h(t)}</span>`).join('')}</div>
        ${na ? `<div class="small">Следующая встреча: <b>${WD[parseD(na.d).getDay()]} ${fmtD(na.d).slice(0, 5)} ${na.a.time}</b></div>` : ''}
        <button class="link small" id="pdf">Сохранить в PDF</button>
      </div>
      <div class="tabs">${Object.entries(tabs).map(([k, v]) => `<button class="${tab === k ? 'on' : ''}" data-go="#/client/${id}/${k}">${v}</button>`).join('')}</div>
      <div class="tab-body">${body}</div>
      <div class="actions"><button class="primary" data-go="#/session-new/${id}">+ Сессия</button><button id="addf">+ Материал</button></div>`,
    mount(r) {
      $$('[data-kind]', r).forEach(b => b.onclick = () => { ui.kind = b.dataset.kind; render(); });
      $('#addf', r).onclick = () => addFileModal(id);
      $('#pdf', r).onclick = () => pdfModal(id);
      bindFileItems(r);
    },
  };
}

function fileItem(f) {
  const s = f.sessionId && S.sessions.get(f.sessionId);
  const head = `<div class="file-head"><span>${KIND[f.kind]}</span><span class="muted small">${fmtD(f.date)}${s ? ` · к сессии №${h(s.num)}` : ''}</span>
    <button class="icon small" data-fedit="${f.id}" aria-label="Изменить">✎</button></div>
    ${f.caption ? `<div><b>${h(f.caption)}</b></div>` : ''}`;
  let body = '';
  if (f.kind === 'text') body = `<div class="text-preview">${nl(f.text)}</div>`;
  if (f.kind === 'image') body = `<img class="thumb" src="${url(f.blob)}" data-full="${f.id}" alt="">`;
  if (f.kind === 'audio') body = `<audio controls preload="metadata" src="${url(f.blob)}"></audio>
    <div class="tr">${f.transcript ? `<textarea data-tr="${f.id}" rows="4">${h(f.transcript)}</textarea>` : ''}
    <button class="link small" data-trx="${f.id}">${f.transcript ? 'Расшифровать заново' : 'Расшифровать'}</button>
    <div class="muted small" id="trp-${f.id}"></div></div>`;
  if (f.kind === 'pdf' || f.kind === 'other') body = `<a class="btn small" href="${url(f.blob)}" download="${h(f.name)}">Открыть ${h(f.name)}</a>`;
  return `<div class="card file">${head}${body}</div>`;
}
function bindFileItems(r) {
  $$('[data-fedit]', r).forEach(b => b.onclick = () => fileMeta(b.dataset.fedit));
  $$('[data-full]', r).forEach(i => i.onclick = () => modal(`<img class="full" src="${i.src}" alt=""><button data-close>Закрыть</button>`));
  $$('[data-trx]', r).forEach(b => b.onclick = () => transcribe(b.dataset.trx));
  $$('[data-tr]', r).forEach(t => t.onchange = async () => { const f = S.files.get(t.dataset.tr); f.transcript = t.value; await save('files', f); toast('Сохранено'); });
}

// ================= session form =================
function vSession(id, cid, date) {
  const s = id ? S.sessions.get(id) : { clientId: cid, date: date || today(), num: sessionsOf(cid).length + 1, worked: '', methods: '', newRequest: '', homework: '', note: '' };
  if (!s || !S.clients.get(s.clientId)) return;
  return {
    html: `<header><button class="back" data-back>‹</button><h1>${id ? 'Сессия' : 'Новая сессия'}</h1></header>
      <div class="muted center">${h(clientName(s.clientId))}</div>
      <form id="f" class="form">
        <div class="two"><label>Дата<input name="date" type="date" required value="${h(s.date)}"></label>
        <label>Номер<input name="num" type="number" min="1" required value="${h(s.num)}"></label></div>
        <label>С чем работали<textarea name="worked" rows="3">${h(s.worked)}</textarea></label>
        <label>Методики<input name="methods" value="${h(s.methods)}"></label>
        <label class="check"><input type="checkbox" id="nrq" ${s.newRequest ? 'checked' : ''}> Появился новый запрос</label>
        <label id="nrl" ${s.newRequest ? '' : 'hidden'}>Новый запрос<input name="newRequest" value="${h(s.newRequest)}"></label>
        <label>Выданное ДЗ<input name="homework" value="${h(s.homework)}"></label>
        <label>Заметка<textarea name="note" rows="2">${h(s.note)}</textarea></label>
        <button class="primary">Сохранить</button>
        ${id ? '<button type="button" class="danger" id="del">Удалить сессию</button>' : ''}
      </form>`,
    mount(r) {
      $('[data-back]', r).onclick = back;
      $('#nrq', r).onchange = e => { $('#nrl', r).hidden = !e.target.checked; };
      $('#f', r).onsubmit = async e => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        if (!$('#nrq', r).checked) f.newRequest = '';
        await save('sessions', { ...s, ...f, num: +f.num, id: s.id || uid() });
        location.replace(`#/client/${s.clientId}`);
      };
      $('#del', r)?.addEventListener('click', async () => {
        if (!confirm('Удалить эту сессию? Материалы клиента останутся.')) return;
        for (const f of filesOf(s.clientId).filter(f => f.sessionId === id)) { f.sessionId = ''; await save('files', f); }
        await del('sessions', id);
        location.replace(`#/client/${s.clientId}`);
      });
    },
  };
}

// ================= files: add / record / edit =================
function addFileModal(cid) {
  const m = modal(`<h2>Добавить материал</h2>
    <div class="grid2">
      <label class="btn big">📷 Камера<input type="file" accept="image/*" capture="environment" hidden data-pick></label>
      <label class="btn big">📁 Файл<input type="file" multiple hidden data-pick></label>
      <button class="btn big" id="txt">📝 Текст</button>
      <button class="btn big" id="rec">🎙 Записать</button>
    </div><button data-close>Отмена</button>`);
  $$('[data-pick]', m).forEach(i => {
    i.onclick = () => { S.away = true; };
    i.onchange = async () => {
      const files = [...i.files]; if (!files.length) return;
      const saved = [];
      for (const file of files) saved.push(await saveUpload(cid, file));
      if (saved.length === 1) fileMeta(saved[0].id); else { closeModal(); toast(`Добавлено: ${saved.length}`); render(); }
    };
  });
  $('#txt', m).onclick = () => fileMeta(null, cid);
  $('#rec', m).onclick = () => recordModal(cid);
}
async function saveUpload(cid, file) {
  const mime = file.type || 'application/octet-stream', kind = kindOf(mime, file.name);
  const rec = { id: uid(), clientId: cid, sessionId: '', kind, name: file.name, mime, caption: '', date: today() };
  if (kind === 'text') rec.text = await file.text(); else rec.blob = file;
  return save('files', rec);
}

// id = существующий файл; без id — новый текстовый материал клиента cid
function fileMeta(id, cid) {
  const f = id ? S.files.get(id) : { id: uid(), clientId: cid, sessionId: '', kind: 'text', name: 'текст', mime: 'text/plain', caption: '', date: today(), text: '' };
  const ss = sessionsOf(f.clientId);
  const m = modal(`<h2>${KIND[f.kind]}</h2><form id="ff" class="form">
    <label>Подпись<input name="caption" value="${h(f.caption)}" placeholder="ДЗ: дневник эмоций, неделя 2"></label>
    ${f.kind === 'text' ? `<label>Текст<textarea name="text" rows="8" required>${h(f.text)}</textarea></label>` : ''}
    <div class="two"><label>Дата<input name="date" type="date" required value="${h(f.date)}"></label>
    <label>К сессии<select name="sessionId"><option value="">—</option>${ss.map(s => `<option value="${s.id}" ${f.sessionId === s.id ? 'selected' : ''}>№${h(s.num)} · ${fmtD(s.date)}</option>`).join('')}</select></label></div>
    <button class="primary">Сохранить</button>
    ${id ? '<button type="button" class="danger" id="fdel">Удалить материал</button>' : '<button type="button" data-close>Отмена</button>'}
  </form>`, { sticky: f.kind === 'text' });
  $('#ff', m).onsubmit = async e => {
    e.preventDefault();
    Object.assign(f, Object.fromEntries(new FormData(e.target)));
    await save('files', f); closeModal(); toast('Сохранено');
    location.hash === `#/client/${f.clientId}/files` ? render() : (location.hash = `#/client/${f.clientId}/files`);
  };
  $('#fdel', m)?.addEventListener('click', async () => {
    if (!confirm('Удалить этот материал? Отменить будет нельзя.')) return;
    await del('files', id); closeModal(); render();
  });
}

async function recordModal(cid) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { return alert('Нет доступа к микрофону. Разрешите его в настройках браузера.\n' + e.message); }
  const rec = new MediaRecorder(stream), chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  let wl; try { wl = await navigator.wakeLock?.request('screen'); } catch {}
  const m = modal(`<h2>Запись</h2><div class="rec-time" id="rt">0:00</div><p class="muted small center">Не сворачивайте приложение — при сворачивании запись остановится и сохранится.</p>
    <div class="two"><button id="rp">Пауза</button><button id="rs" class="primary">Стоп и сохранить</button></div>`, { sticky: true });
  S.recording = true; rec.start(1000);
  let ms = 0, last = Date.now();
  const timer = setInterval(() => { if (rec.state === 'recording') ms += Date.now() - last; last = Date.now(); $('#rt', m) && ($('#rt', m).textContent = dur(ms)); }, 250);
  let done = false;
  const stop = async () => {
    if (done) return; done = true;
    document.removeEventListener('visibilitychange', onHide);
    clearInterval(timer);
    await new Promise(r => { rec.onstop = r; rec.state === 'inactive' ? r() : rec.stop(); });
    stream.getTracks().forEach(t => t.stop()); wl?.release(); S.recording = false;
    const mime = (rec.mimeType || 'audio/webm').split(';')[0], ext = mime.split('/')[1];
    const f = await save('files', { id: uid(), clientId: cid, sessionId: '', kind: 'audio', name: `запись-${today()}.${ext}`, mime,
      caption: `Запись ${dur(ms)}`, date: today(), blob: new Blob(chunks, { type: mime }) });
    fileMeta(f.id);
  };
  const onHide = () => document.hidden && stop();
  document.addEventListener('visibilitychange', onHide);
  $('#rp', m).onclick = e => { if (rec.state === 'recording') { rec.pause(); e.target.textContent = 'Продолжить'; } else { rec.resume(); e.target.textContent = 'Пауза'; } };
  $('#rs', m).onclick = stop;
}

// ================= transcription =================
let worker, trBusy = false;
async function transcribe(id) {
  if (trBusy) return toast('Уже идёт расшифровка другого аудио');
  const f = S.files.get(id);
  if (f.transcript && !confirm('Заменить текущую расшифровку новой?')) return;
  const set = t => { const e = $('#trp-' + id); if (e) e.textContent = t; };
  trBusy = true;
  let wl, timer;
  try {
    try { wl = await navigator.wakeLock?.request('screen'); } catch {}
    set('Подготовка аудио…');
    const ac = new AudioContext({ sampleRate: 16000 });
    const buf = await ac.decodeAudioData(await f.blob.arrayBuffer()); ac.close();
    let pcm = buf.getChannelData(0);
    if (buf.numberOfChannels > 1) { const r = buf.getChannelData(1); pcm = pcm.map((v, i) => (v + r[i]) / 2); }
    worker ||= new Worker('./whisper-worker.js', { type: 'module' });
    const prog = {};
    const text = await new Promise((res, rej) => {
      worker.onmessage = ({ data: d }) => {
        if (d.type === 'progress' && d.status === 'progress' && d.total) {
          prog[d.file] = [d.loaded, d.total];
          const v = Object.values(prog), L = v.reduce((a, x) => a + x[0], 0), T = v.reduce((a, x) => a + x[1], 0);
          set(`Загрузка модели (один раз, нужен интернет): ${Math.round(L / T * 100)}% · ${mb(T)}`);
        } else if (d.type === 'ready') {
          const t0 = Date.now();
          timer = setInterval(() => set(`Расшифровка… ${dur(Date.now() - t0)} (аудио ${dur(buf.duration * 1000)}). Не закрывайте приложение.`), 1000);
        } else if (d.type === 'done') res(d.text);
        else if (d.type === 'error') rej(new Error(d.message));
      };
      worker.onerror = e => rej(new Error(e.message || 'не удалось запустить расшифровку'));
      worker.postMessage({ audio: pcm, model: S.set.model });
    });
    f.transcript = text || '(речь не распознана)';
    await save('files', f);
    toast('Расшифровка готова');
    if (location.hash.startsWith(`#/client/${f.clientId}`)) render();
  } catch (e) {
    worker?.terminate(); worker = null;
    set('Не получилось: ' + e.message + (navigator.onLine ? '' : ' — для первой расшифровки нужен интернет (скачать модель).'));
  } finally { clearInterval(timer); wl?.release(); trBusy = false; }
}

// ================= PDF =================
function pdfModal(cid) {
  const m = modal(`<h2>Карточка в PDF</h2><form id="pf" class="form">
    <label class="check"><input type="checkbox" name="info" checked> Данные клиента</label>
    <label class="check"><input type="checkbox" name="hideContact" checked> Скрыть контакт</label>
    <label class="check"><input type="checkbox" name="requests" checked> Запросы</label>
    <label class="check"><input type="checkbox" name="sessions" checked> Ведение (сессии)</label>
    <div class="two"><label>С<input type="date" name="from"></label><label>По<input type="date" name="to"></label></div>
    <label class="check"><input type="checkbox" name="texts" checked> Тексты и расшифровки аудио</label>
    <label class="check"><input type="checkbox" name="images"> Картинки ДЗ</label>
    <p class="muted small">Откроется окно печати — выберите «Сохранить как PDF».</p>
    <button class="primary">Сформировать</button><button type="button" data-close>Отмена</button></form>`);
  $('#pf', m).onsubmit = e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); closeModal(); printClient(cid, o); };
}
async function printClient(cid, o) {
  const c = S.clients.get(cid);
  const inR = d => (!o.from || d >= o.from) && (!o.to || d <= o.to);
  const ss = sessionsOf(cid).filter(s => inR(s.date)).reverse();
  const fs = filesOf(cid).filter(f => inR(f.date)).reverse();
  let p = `<h1>${h(c.name)}</h1><p class="muted">Сформировано ${fmtD(today())}${o.from || o.to ? ` · период ${fmtD(o.from) || '…'} — ${fmtD(o.to) || '…'}` : ''}</p>`;
  if (o.info) p += `<p>${[c.age && c.age + ' лет', c.gender, STATUS[c.status], 'с ' + fmtD(c.start)].filter(Boolean).map(h).join(' · ')}
    ${!o.hideContact && c.contact ? `<br>Контакт: ${h(c.contact)}` : ''}${c.tags?.length ? `<br>Метки: ${h(c.tags.join(', '))}` : ''}</p>`;
  if (o.requests) p += `<h2>Запросы</h2><p><b>${fmtD(c.start)}</b> (первичный): ${nl(c.request)}</p>` +
    sessionsOf(cid).filter(s => s.newRequest).reverse().map(s => `<p><b>${fmtD(s.date)}</b> (сессия №${h(s.num)}): ${h(s.newRequest)}</p>`).join('');
  if (o.sessions && ss.length) p += `<h2>Ведение</h2>` + ss.map(s => `<div class="p-s"><b>№${h(s.num)} · ${fmtD(s.date)}</b>
    ${s.worked ? `<br>С чем работали: ${nl(s.worked)}` : ''}${s.methods ? `<br>Методики: ${h(s.methods)}` : ''}
    ${s.newRequest ? `<br>Новый запрос: ${h(s.newRequest)}` : ''}${s.homework ? `<br>ДЗ: ${h(s.homework)}` : ''}${s.note ? `<br>Заметка: ${nl(s.note)}` : ''}</div>`).join('');
  const tx_ = fs.filter(f => f.kind === 'text' || f.kind === 'audio');
  if (o.texts && tx_.length) p += `<h2>Тексты и аудио</h2>` + tx_.map(f => `<div class="p-s"><b>${fmtD(f.date)} · ${KIND[f.kind]}${f.caption ? ' · ' + h(f.caption) : ''}</b><br>
    ${f.kind === 'text' ? nl(f.text) : f.transcript ? nl(f.transcript) : '<i>без расшифровки</i>'}</div>`).join('');
  const imgs = fs.filter(f => f.kind === 'image');
  if (o.images && imgs.length) p += `<h2>Картинки</h2>` + imgs.map(f => `<div class="p-img"><b>${fmtD(f.date)}${f.caption ? ' · ' + h(f.caption) : ''}</b><br><img src="${url(f.blob)}"></div>`).join('');
  const pr = $('#print'); pr.innerHTML = p;
  await Promise.all($$('img', pr).map(i => i.decode().catch(() => {})));
  const old = document.title; document.title = `${c.name} — ${fmtD(today())}`;
  S.away = true; window.print(); document.title = old;
}

// ================= schedule =================
function vSchedule(d) {
  d = /^\d{4}-\d\d-\d\d$/.test(d || '') ? d : today();
  const mon = addDays(d, -((parseD(d).getDay() + 6) % 7));
  const week = [...Array(7)].map((_, i) => addDays(mon, i));
  const items = apptsOn(d).map(a => ({ a, s: toMin(a.time), e: toMin(a.time) + (+a.dur || 50) }));
  items.forEach((x, i) => items.forEach((y, j) => { if (i !== j && x.s < y.e && y.s < x.e) x.clash = true; }));
  const st = Math.min(S.set.dayStart, ...items.map(x => Math.floor(x.s / 60)));
  const en = Math.max(S.set.dayEnd, st + 1, ...items.map(x => Math.ceil(x.e / 60)));
  const HP = 64, td = today(), M = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const dd = parseD(d);
  return {
    html: `<header><h1>Расписание</h1>${d !== td ? `<button class="link" data-go="#/schedule/${td}">Сегодня</button>` : ''}</header>
      <div class="week"><button class="icon" data-go="#/schedule/${addDays(d, -7)}">‹</button>
      ${week.map(w => `<button class="wd ${w === d ? 'on' : ''} ${w === td ? 'today' : ''}" data-go="#/schedule/${w}"><span>${WD[parseD(w).getDay()]}</span><b>${parseD(w).getDate()}</b>${apptsOn(w).length ? '<i></i>' : ''}</button>`).join('')}
      <button class="icon" data-go="#/schedule/${addDays(d, 7)}">›</button></div>
      <div class="day-title">${WD[dd.getDay()]}, ${dd.getDate()} ${M[dd.getMonth()]} · встреч: ${items.length}</div>
      <div class="grid" id="grid" style="height:${(en - st) * HP}px">
        ${[...Array(en - st)].map((_, i) => `<div class="hour" style="top:${i * HP}px"><span>${pad(st + i)}:00</span></div>`).join('')}
        ${items.map(x => `<button class="appt ${x.clash ? 'clash' : ''} ${x.a.clientId ? '' : 'other'}" data-ap="${x.a.id}" style="top:${(x.s - st * 60) * HP / 60}px;height:${Math.max((x.e - x.s) * HP / 60, 28)}px">
          <b>${x.a.time}</b> ${h(x.a.clientId ? clientName(x.a.clientId) : x.a.title)}${x.a.clientId && x.a.title ? ' · ' + h(x.a.title) : ''}
          ${x.a.format ? `<span class="small">· ${h(x.a.format)}</span>` : ''}${x.a.weekly ? ' 🔁' : ''}${x.clash ? ' ⚠️' : ''}</button>`).join('')}
      </div><p class="muted small center">Нажмите на пустой час, чтобы добавить встречу</p>`,
    mount(r) {
      $('#grid', r).onclick = e => {
        const ap = e.target.closest('[data-ap]');
        if (ap) return apptModal(ap.dataset.ap, d);
        const y = e.clientY - $('#grid', r).getBoundingClientRect().top;
        apptModal(null, d, fromMin((st + Math.floor(y / HP)) * 60));
      };
    },
  };
}
function apptModal(id, d, time) {
  const a = id ? S.appts.get(id) : { clientId: '', title: '', date: d, time, dur: S.set.defDur, format: '', note: '', weekly: false, exceptions: [] };
  const cs = all('clients').sort((x, y) => (x.status === 'active' ? 0 : 1) - (y.status === 'active' ? 0 : 1) || x.name.localeCompare(y.name, 'ru'));
  const series = id && a.weekly;
  const m = modal(`<h2>${id ? 'Встреча' : 'Новая встреча'}</h2><form id="af" class="form">
    <label>Клиент<select name="clientId"><option value="">— без клиента —</option>${cs.map(c => `<option value="${c.id}" ${a.clientId === c.id ? 'selected' : ''}>${h(c.name)}${c.status !== 'active' ? ' (' + STATUS[c.status].toLowerCase() + ')' : ''}</option>`).join('')}</select></label>
    <label>Название / пометка<input name="title" value="${h(a.title)}" placeholder="супервизия, личное…"></label>
    <div class="three"><label>${series ? 'Серия с' : 'Дата'}<input type="date" name="date" required value="${h(a.date)}"></label>
    <label>Время<input type="time" name="time" required value="${h(a.time)}"></label>
    <label>Мин.<input type="number" name="dur" min="5" step="5" required value="${h(a.dur)}"></label></div>
    <label>Формат<select name="format">${['', 'очно', 'онлайн'].map(x => `<option ${a.format === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>Заметка<input name="note" value="${h(a.note)}"></label>
    <label class="check"><input type="checkbox" name="weekly" ${a.weekly ? 'checked' : ''}> Каждую неделю в это время</label>
    ${series ? '<p class="muted small">Изменения применятся ко всей серии.</p>' : ''}
    <button class="primary">Сохранить</button>
    ${id && a.clientId ? `<div class="two"><button type="button" data-go="#/client/${a.clientId}">Карточка</button><button type="button" data-go="#/session-new/${a.clientId}/${d}">Начать сессию</button></div>` : ''}
    ${id ? (series ? `<button type="button" class="danger" data-rm="one">Отменить только ${fmtD(d).slice(0, 5)}</button>
      <button type="button" class="danger" data-rm="future">Удалить с ${fmtD(d).slice(0, 5)} и далее</button>` : '<button type="button" class="danger" data-rm="all">Удалить</button>') : ''}
    <button type="button" data-close>Закрыть</button></form>`);
  $$('[data-go]', m).forEach(b => b.addEventListener('click', closeModal));
  $('#af', m).onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (!f.clientId && !f.title.trim()) return alert('Выберите клиента или напишите название');
    await save('appts', { ...a, ...f, dur: +f.dur, weekly: !!f.weekly, id: a.id || uid() });
    closeModal(); render();
  };
  $$('[data-rm]', m).forEach(b => b.onclick = async () => {
    const k = b.dataset.rm;
    if (!confirm(k === 'one' ? `Отменить встречу ${fmtD(d)}? Остальные в серии останутся.` : k === 'future' ? `Удалить эту и все следующие встречи серии?` : 'Удалить встречу?')) return;
    if (k === 'one') { a.exceptions = [...(a.exceptions || []), d]; await save('appts', a); }
    else if (k === 'future' && d > a.date) { a.until = d; await save('appts', a); }
    else await del('appts', a.id);
    closeModal(); render();
  });
}

// ================= settings =================
function vSettings() {
  const st = S.set;
  return {
    html: `<header><h1>Настройки</h1></header>
      <section class="card"><h2>Резервная копия</h2>
        <p class="small">Последняя выгрузка: <b>${st.lastExport ? new Date(st.lastExport).toLocaleString('ru') : 'ни разу'}</b></p>
        <div class="two"><button class="primary" id="exp">Выгрузить базу</button><label class="btn">Загрузить базу<input type="file" accept=".zip,application/zip" hidden id="imp"></label></div>
        <label>Напоминать, если не сохраняли дольше (дней)<input type="number" min="1" id="rd" value="${st.remindDays}"></label>
        <p class="small" id="stor">Хранилище: проверяю…</p>
      </section>
      <section class="card help"><h2>Как хранить и переносить базу</h2>
        <p><b>Где данные.</b> Только на этом устройстве, внутри приложения. В интернет ничего не отправляется. На телефоне и на компьютере базы разные — сами они не синхронизируются.</p>
        <p><b>Как сохранить копию.</b> «Выгрузить базу» → получится один файл <code>kartoteka-ГГГГ-ММ-ДД.zip</code>. Нажмите «Сохранить в Загрузки» или «Отправить» (например, в Google Диск). Делайте это раз в 1–2 недели и обязательно перед сменой телефона.</p>
        <p><b>Как восстановить или перенести.</b> Установите приложение на новом устройстве → Настройки → «Загрузить базу» → выберите файл .zip.<br>
        «Заменить» — база станет точной копией файла.<br>«Объединить» — записи из файла добавятся к текущим, совпадающие обновятся до более новой версии.</p>
        <p><b>Важно (Android).</b><br>• Открывайте приложение с иконки на главном экране.<br>• Не удаляйте приложение и не очищайте данные Chrome / «данные сайтов» — вместе с ними пропадёт база.<br>
        • Файл копии содержит конфиденциальные данные клиентов: не пересылайте его в мессенджерах и не храните в общих папках.</p>
        <p><b>PIN.</b> Если забыть PIN, восстановить его нельзя — только сбросить приложение и загрузить базу из копии.</p>
      </section>
      <section class="card"><h2>PIN и блокировка</h2>
        <label>Блокировать без действий через (мин.)<input type="number" min="1" id="lm" value="${st.lockMin}"></label>
        <button id="chpin">Сменить PIN</button>
      </section>
      <section class="card"><h2>Расписание</h2>
        <div class="three"><label>День с (ч)<input type="number" min="0" max="23" id="ds" value="${st.dayStart}"></label>
        <label>до (ч)<input type="number" min="1" max="24" id="de" value="${st.dayEnd}"></label>
        <label>Встреча (мин.)<input type="number" min="5" step="5" id="dd" value="${st.defDur}"></label></div>
      </section>
      <section class="card"><h2>Расшифровка аудио</h2>
        <label>Модель<select id="md"><option value="base" ${st.model === 'base' ? 'selected' : ''}>Быстрее (~80 МБ)</option>
        <option value="small" ${st.model === 'small' ? 'selected' : ''}>Точнее, но медленнее (~250 МБ)</option></select></label>
        <p class="muted small">Модель скачивается один раз при первой расшифровке (лучше по Wi-Fi), дальше работает без интернета. Голос никуда не отправляется. На телефоне минута аудио расшифровывается примерно 1–3 минуты.</p>
      </section>
      <p class="muted small center">Картотека · тестовая версия</p>`,
    mount(r) {
      const num = (sel, key) => $(sel, r).onchange = async e => { const v = +e.target.value; if (v > 0 || key === 'dayStart') { st[key] = v; await saveSet(); toast('Сохранено'); } };
      num('#rd', 'remindDays'); num('#lm', 'lockMin'); num('#ds', 'dayStart'); num('#de', 'dayEnd'); num('#dd', 'defDur');
      $('#md', r).onchange = async e => { st.model = e.target.value; await saveSet(); worker?.terminate(); worker = null; toast('Сохранено'); };
      $('#exp', r).onclick = exportDb;
      $('#imp', r).onclick = () => { S.away = true; };
      $('#imp', r).onchange = e => e.target.files[0] && importDb(e.target.files[0]);
      $('#chpin', r).onclick = () => pinScreen('setup', true);
      (async () => {
        const p = await navigator.storage?.persisted?.(), e = await navigator.storage?.estimate?.();
        $('#stor', r).innerHTML = `Хранилище: ${p ? '<b>защищено</b> от автоочистки' : '<b class="warn">не защищено</b> — установите приложение на главный экран и чаще делайте копии'}${e ? ` · занято ${mb(e.usage)}` : ''}`;
      })();
    },
  };
}

// ================= backup =================
async function exportDb() {
  toast('Готовлю файл…', 60000);
  const entries = {}, files = [];
  for (const f of all('files')) {
    const { blob, ...meta } = f;
    if (blob) { meta.path = 'files/' + f.id; entries[meta.path] = new Uint8Array(await blob.arrayBuffer()); }
    files.push(meta);
  }
  const data = { app: 'kartoteka', format: 1, exportedAt: new Date().toISOString(), clients: all('clients'), sessions: all('sessions'), appts: all('appts'), files };
  entries['data.json'] = strToU8(JSON.stringify(data));
  // ponytail: весь архив собирается в памяти — при базе в несколько ГБ телефону может не хватить памяти; тогда потоковый zip (fflate Zip) по частям
  const zip = zipSync(entries, { level: 0 });
  const file = new File([zip], `kartoteka-${today()}.zip`, { type: 'application/zip' });
  $('#toast').hidden = true;
  const done = async () => { S.set.lastExport = Date.now(); await saveSet(); };
  const m = modal(`<h2>Копия готова</h2><p>${file.name} · ${mb(file.size)}<br><span class="muted small">клиентов ${data.clients.length}, сессий ${data.sessions.length}, материалов ${files.length}</span></p>
    <a class="btn primary" id="dl" href="${url(file)}" download="${file.name}">Сохранить в «Загрузки»</a>
    ${navigator.canShare?.({ files: [file] }) ? '<button id="sh">Отправить (Google Диск и др.)</button>' : ''}
    <button data-close>Закрыть</button>`);
  $('#dl', m).addEventListener('click', () => { done(); toast('Файл сохранён в «Загрузки»'); });
  $('#sh', m)?.addEventListener('click', async () => {
    S.away = true;
    try { await navigator.share({ files: [file], title: file.name }); await done(); toast('Готово'); } catch (e) { if (e.name !== 'AbortError') alert(e.message); }
  });
}

// Файл копии — внешний ввод: приводим поля к ожидаемым типам, чтобы кривая запись не уронила экраны.
const str = (v, d = '') => typeof v === 'string' ? v : d;
const isD = v => /^\d{4}-\d\d-\d\d$/.test(v);
function norm(data) {
  const base = r => ({ ...r, updatedAt: +r.updatedAt || 0 });
  return {
    clients: data.clients.map(r => ({ ...base(r), name: str(r.name).trim() || 'Без имени', request: str(r.request), contact: str(r.contact),
      gender: str(r.gender), start: isD(r.start) ? r.start : today(), status: STATUS[r.status] ? r.status : 'active',
      tags: Array.isArray(r.tags) ? r.tags.map(String) : [] })),
    sessions: data.sessions.filter(r => typeof r.clientId === 'string').map(r => ({ ...base(r), date: isD(r.date) ? r.date : today(), num: +r.num || 1,
      ...Object.fromEntries(['worked', 'methods', 'newRequest', 'homework', 'note'].map(k => [k, str(r[k])])) })),
    appts: data.appts.filter(r => isD(r.date) && /^\d\d:\d\d$/.test(r.time)).map(r => ({ ...base(r), dur: +r.dur || 50, title: str(r.title),
      clientId: str(r.clientId), format: str(r.format), note: str(r.note), exceptions: Array.isArray(r.exceptions) ? r.exceptions.filter(isD) : [],
      until: isD(r.until) ? r.until : undefined, weekly: !!r.weekly })),
    files: data.files.filter(r => typeof r.clientId === 'string').map(r => ({ ...base(r), kind: KIND[r.kind] ? r.kind : 'other',
      date: isD(r.date) ? r.date : today(), caption: str(r.caption), name: str(r.name, 'файл'), mime: str(r.mime, 'application/octet-stream'),
      sessionId: str(r.sessionId), text: str(r.text), transcript: str(r.transcript), path: str(r.path) })),
  };
}

async function importDb(file) {
  let data, entries;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    data = JSON.parse(strFromU8(entries['data.json']));
    const ok = data.app === 'kartoteka' && data.format === 1 &&
      ['clients', 'sessions', 'appts', 'files'].every(k => Array.isArray(data[k]) && data[k].every(r => r && typeof r.id === 'string'));
    if (!ok) throw 0;
  } catch { return alert('Этот файл не похож на копию Картотеки или повреждён.'); }
  const m = modal(`<h2>Загрузить базу</h2><p>Копия от <b>${new Date(data.exportedAt).toLocaleString('ru')}</b><br>
    клиентов ${data.clients.length}, сессий ${data.sessions.length}, материалов ${data.files.length}, встреч ${data.appts.length}</p>
    <button class="primary" id="merge">Объединить с текущей</button>
    <button class="danger" id="repl">Заменить текущую полностью</button>
    <button data-close>Отмена</button>`);
  const apply = async replace => {
    const recs = norm(data);
    let lost = 0;
    recs.files = recs.files.filter(r => {
      if (!r.path) return true;
      if (!entries[r.path]) { lost++; return false; }
      r.blob = new Blob([entries[r.path]], { type: r.mime }); delete r.path; return true;
    });
    const stores = ['clients', 'sessions', 'appts', 'files'];
    let n = 0;
    await tx(stores, t => stores.forEach(s => {
      const os = t.objectStore(s);
      if (replace) os.clear();
      recs[s].forEach(r => { const cur = !replace && S[s].get(r.id); if (!cur || (r.updatedAt || 0) > (cur.updatedAt || 0)) { os.put(r); n++; } });
    }));
    await load(); closeModal(); location.hash = '#/clients'; render();
    alert(`Готово: загружено записей ${n}.${lost ? `\nНе найдено в архиве файлов: ${lost}.` : ''}`);
  };
  $('#merge', m).onclick = () => apply(false);
  $('#repl', m).onclick = () => {
    if (S.clients.size && !confirm('Текущая база будет полностью стёрта и заменена копией из файла.\nВы сохранили копию текущей базы?')) return;
    apply(true);
  };
}

// ================= PIN / lock =================
async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function pinScreen(mode, cancellable = false) {
  const L = $('#lock'); L.hidden = false;
  let pin = '', first = '';
  const title = () => mode === 'enter' ? 'Введите PIN' : first ? 'Повторите PIN' : 'Придумайте PIN (4–6 цифр)';
  L.innerHTML = `<div class="pin"><h2 id="pt"></h2><div class="dots" id="pd"></div><div class="msg" id="pm"></div>
    <div class="keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, 'OK'].map(k => `<button data-k="${k}">${k}</button>`).join('')}</div>
    ${mode === 'enter' ? '<button class="link small" id="forgot">Забыли PIN?</button>' : ''}${cancellable ? '<button class="link" id="pc">Отмена</button>' : ''}</div>`;
  const draw = (msg = '') => { $('#pt', L).textContent = title(); $('#pd', L).textContent = '●'.repeat(pin.length) + '○'.repeat(Math.max(0, 4 - pin.length)); $('#pm', L).textContent = msg; };
  draw();
  const submit = async () => {
    if (mode === 'enter') {
      const until = +localStorage.pinLockUntil || 0;
      if (Date.now() < until) { pin = ''; return draw(`Подождите ${Math.ceil((until - Date.now()) / 1000)} сек.`); }
      if (await sha(S.set.pinSalt + pin) === S.set.pinHash) { localStorage.pinFails = 0; L.hidden = true; L.innerHTML = ''; lastAct = Date.now(); return; }
      const fails = (+localStorage.pinFails || 0) + 1; localStorage.pinFails = fails;
      if (fails >= 5) { localStorage.pinFails = 0; localStorage.pinLockUntil = Date.now() + 60000; }
      pin = ''; return draw(fails >= 5 ? 'Слишком много попыток. Подождите минуту.' : 'Неверный PIN');
    }
    if (pin.length < 4) return draw('Нужно минимум 4 цифры');
    if (!first) { first = pin; pin = ''; return draw(); }
    if (pin !== first) { first = pin = ''; return draw('PIN не совпал, попробуйте снова'); }
    S.set.pinSalt = uid(); S.set.pinHash = await sha(S.set.pinSalt + pin); S.set.pinLen = pin.length; await saveSet();
    L.hidden = true; L.innerHTML = ''; toast('PIN сохранён');
    if (!started) start();
  };
  $$('[data-k]', L).forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (k === '⌫') pin = pin.slice(0, -1); else if (k === 'OK') return submit(); else if (pin.length < 6) pin += k;
    draw();
    if (mode === 'enter' && pin.length >= 4 && pin.length === S.set.pinLen) submit();
  });
  $('#pc', L)?.addEventListener('click', () => { L.hidden = true; L.innerHTML = ''; });
  $('#forgot', L)?.addEventListener('click', async () => {
    if (!confirm('Восстановить PIN нельзя. Можно только сбросить приложение: ВСЯ база на этом устройстве будет удалена, потом её можно загрузить из файла копии.\n\nСбросить?')) return;
    if (!confirm('Точно удалить все данные на этом устройстве?')) return;
    (await db()).close(); indexedDB.deleteDatabase('kartoteka'); localStorage.clear(); location.reload();
  });
}
// модалку не закрываем: несохранённый ввод остаётся под экраном блокировки
const lock = () => { if (S.set.pinHash && $('#lock').hidden) pinScreen('enter'); };
let lastAct = Date.now();
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => lastAct = Date.now(), true));
setInterval(() => { if (!S.recording && Date.now() - lastAct > S.set.lockMin * 60000) lock(); }, 10000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (!S.away && !S.recording) lock(); }
  else { S.away = false; lastAct = Date.now(); }
});

// ================= start =================
let started = false;
function start() { started = true; render(); }
(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  await load();
  navigator.storage?.persist?.();
  if (!S.set.pinHash) pinScreen('setup');
  else { start(); pinScreen('enter'); }
})();
