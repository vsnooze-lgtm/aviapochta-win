/* Авиапочта для Windows — главный процесс Electron.
 * Хранит данные в %APPDATA%\Aviapochta (contacts.json, history.json, letters.json,
 * tracking.json, settings.json, postcode_cache.json), обращается к API отслеживания
 * Почты России и к геосервису определения города по индексу из main-процесса
 * (без CORS и прокси), печатает и сохраняет наклейку A4 через встроенный Chromium. */
"use strict";

const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");

const tracking = require("./tracking");

app.setPath("userData", path.join(app.getPath("appData"), "Aviapochta"));
const DATA_DIR = app.getPath("userData");
const FILES = {
  contacts: path.join(DATA_DIR, "contacts.json"),
  history: path.join(DATA_DIR, "history.json"),
  letters: path.join(DATA_DIR, "letters.json"),
  tracking: path.join(DATA_DIR, "tracking.json"),
  settings: path.join(DATA_DIR, "settings.json"),
  cityCache: path.join(DATA_DIR, "postcode_cache.json")
};
const HISTORY_LIMIT = 50;

let mainWindow = null;

// ---------- файлы данных ----------

function ensureDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { /* ignore */ }
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  ensureDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

// ---------- адрес: разбор старого формата (одна/две строки) ----------

const STREET_WORDS = new Set([
  "ул", "улица", "пр", "пр-т", "просп", "проспект", "пер", "переулок",
  "пл", "площадь", "ш", "шоссе", "б-р", "бульвар", "наб", "набережная",
  "проезд", "пр-д", "туп", "тупик", "мкр", "микрорайон", "аллея",
  "тракт", "линия", "квартал", "тер", "территория"
]);
const UNIT_WORDS = new Set([
  "кв", "квартира", "оф", "офис", "помещ", "помещение", "комн", "комната",
  "каб", "кабинет", "а/я", "ящик", "абонентский"
]);

function firstWord(token) {
  const w = String(token || "").toLowerCase().split(/\s+/)[0] || "";
  return w.replace(/[.,]+$/g, "").replace(/^[.,]+/g, "");
}

function splitUnit(text) {
  const tokens = String(text || "").split(",").map(s => s.trim()).filter(Boolean);
  const ui = tokens.findIndex(t => UNIT_WORDS.has(firstWord(t)));
  if (ui < 0) return { street: tokens.join(", "), unit: "" };
  return { street: tokens.slice(0, ui).join(", "), unit: tokens.slice(ui).join(", ") };
}

function parseAddress(raw) {
  const lines = String(raw || "").replace(/\r/g, "").split("\n").map(s => s.trim()).filter(Boolean);
  if (!lines.length) return { city: "", street: "", unit: "" };
  if (lines.length >= 2) {
    const { street, unit } = splitUnit(lines.slice(0, -1).join(", "));
    return { city: lines[lines.length - 1], street, unit };
  }
  const tokens = lines[0].split(",").map(s => s.trim()).filter(Boolean);
  if (tokens.length <= 1) return { city: lines[0], street: "", unit: "" };
  const si = tokens.findIndex(t => STREET_WORDS.has(firstWord(t)));
  if (si >= 0) {
    const city = tokens.slice(0, si).join(", ");
    const { street, unit } = splitUnit(tokens.slice(si).join(", "));
    return { city, street, unit };
  }
  const di = tokens.findIndex(t => ["д", "дом"].includes(firstWord(t)));
  if (di > 0) {
    const streetIdx = di - 1;
    const city = tokens.slice(0, streetIdx).join(", ");
    const { street, unit } = splitUnit(tokens.slice(streetIdx).join(", "));
    return { city, street, unit };
  }
  return { city: lines[0], street: "", unit: "" };
}

// ---------- контакты ----------

function newId() { return crypto.randomUUID(); }

function cleanContact(c) {
  c = c && typeof c === "object" ? c : {};
  const id = typeof c.id === "string" && c.id ? c.id : newId();
  const name = String(c.name || "").trim();
  const index = String(c.index || "").replace(/\D/g, "").slice(0, 6);
  let city = String(c.city || "").trim();
  let street = String(c.street || "").trim();
  let unit = String(c.unit || "").trim();
  if (!city && !street && !unit && c.address) {
    const p = parseAddress(String(c.address));
    city = p.city; street = p.street; unit = p.unit;
  }
  return { id, name, index, city, street, unit };
}

function isEmptyContact(c) {
  return !c.name && !c.index && !c.city && !c.street && !c.unit;
}

function validateContact(c) {
  if (!c.name) return "Укажите «Кому» / «От кого» — имя или организацию.";
  if (c.index && !/^\d{6}$/.test(c.index)) return "Индекс должен состоять из 6 цифр (или оставьте поле пустым).";
  if (c.name.length > 200) return "Имя или организация слишком длинные (до 200 символов).";
  if (c.city.length > 200) return "Город слишком длинный (до 200 символов).";
  if (c.street.length > 300) return "Улица и дом слишком длинные (до 300 символов).";
  if (c.unit.length > 100) return "Квартира/офис слишком длинные (до 100 символов).";
  return null;
}

function loadContacts() {
  const data = readJson(FILES.contacts, { senders: [], recipients: [] });
  const senders = Array.isArray(data) ? data : (Array.isArray(data.senders) ? data.senders : []);
  const recipients = Array.isArray(data) ? [] : (Array.isArray(data.recipients) ? data.recipients : []);
  return {
    senders: senders.map(cleanContact).filter(c => !isEmptyContact(c)),
    recipients: recipients.map(cleanContact).filter(c => !isEmptyContact(c))
  };
}

function saveContacts(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : { senders: input, recipients: [] };
  const clean = list => (Array.isArray(list) ? list : []).map(cleanContact).filter(c => !isEmptyContact(c));
  const store = { senders: clean(src.senders), recipients: clean(src.recipients) };
  writeJsonAtomic(FILES.contacts, store);
  return { ok: true };
}

// ---------- история отправок ----------

function cleanHistoryEntry(e) {
  e = e && typeof e === "object" ? e : {};
  const action = ["print", "pdf", "saved"].includes(e.action) ? e.action : "print";
  return {
    id: typeof e.id === "string" && e.id ? e.id : newId(),
    date: typeof e.date === "string" && e.date ? e.date : new Date().toISOString(),
    action,
    sender: cleanContact(e.sender),
    recipient: cleanContact(e.recipient)
  };
}

function loadHistory() {
  const data = readJson(FILES.history, { entries: [] });
  const list = Array.isArray(data) ? data : (Array.isArray(data.entries) ? data.entries : []);
  return list.map(cleanHistoryEntry).filter(e => !isEmptyContact(e.sender) || !isEmptyContact(e.recipient)).slice(0, HISTORY_LIMIT);
}

function saveHistory(list) {
  const entries = (Array.isArray(list) ? list : []).map(cleanHistoryEntry).slice(0, HISTORY_LIMIT);
  writeJsonAtomic(FILES.history, { entries });
  return { ok: true };
}

// ---------- сохранённые письма (наклейка + трек-номер) ----------

function cleanLetter(l) {
  l = l && typeof l === "object" ? l : {};
  const action = ["print", "pdf", "saved"].includes(l.labelAction) ? l.labelAction : null;
  return {
    id: typeof l.id === "string" && l.id ? l.id : newId(),
    createdAt: typeof l.createdAt === "string" && l.createdAt ? l.createdAt : new Date().toISOString(),
    barcode: tracking.normalize(String(l.barcode || "")),
    sender: cleanContact(l.sender),
    recipient: cleanContact(l.recipient),
    labelDate: typeof l.labelDate === "string" && l.labelDate ? l.labelDate : null,
    labelAction: action
  };
}

function loadLetters() {
  const data = readJson(FILES.letters, { letters: [] });
  const list = Array.isArray(data) ? data : (Array.isArray(data.letters) ? data.letters : []);
  return list.map(cleanLetter).filter(l => !isEmptyContact(l.sender) && !isEmptyContact(l.recipient));
}

function saveLetters(list) {
  const letters = (Array.isArray(list) ? list : []).map(cleanLetter);
  writeJsonAtomic(FILES.letters, { letters });
  return { ok: true };
}

// ---------- настройки (токен API) ----------

function loadSettings() {
  const s = readJson(FILES.settings, {});
  let token = "";
  if (s && typeof s.tokenEnc === "string") {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        token = safeStorage.decryptString(Buffer.from(s.tokenEnc, "base64"));
      }
    } catch (e) { token = ""; }
  } else if (s && typeof s.token === "string") {
    token = s.token;
  }
  return { token: String(token || "").trim() };
}

function saveSettings(input) {
  const token = String((input && input.token) || "").trim();
  let payload = {};
  if (token) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        payload.tokenEnc = safeStorage.encryptString(token).toString("base64");
      } else {
        throw new Error("Защищённое хранилище недоступно. Токен не сохранён.");
      }
    } catch (e) {
      throw new Error("Защищённое хранилище недоступно. Токен не сохранён.");
    }
  }
  writeJsonAtomic(FILES.settings, payload);
  return { token };
}

// ---------- город по индексу (Nominatim → Zippopotam, с кешем) ----------

const cityCache = { loaded: false, map: {} };

function loadCityCache() {
  if (cityCache.loaded) return;
  cityCache.loaded = true;
  const data = readJson(FILES.cityCache, {});
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const k of Object.keys(data)) {
      if (/^\d{6}$/.test(k) && typeof data[k] === "string") cityCache.map[k] = data[k];
    }
  }
}

function storeCity(index, city) {
  loadCityCache();
  cityCache.map[index] = city;
  try { writeJsonAtomic(FILES.cityCache, cityCache.map); } catch (e) { /* ignore */ }
}

function formatCity(rawCity, rawRegion) {
  const raw = String(rawCity || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  const prefixes = ["г.", "г ", "пгт", "пос.", "пос ", "посёлок", "поселок", "дер.", "с.", "ст-ца", "станица"];
  const hasPrefix = prefixes.some(p => lower.startsWith(p));
  const city = hasPrefix ? raw : "г. " + raw;
  let region = String(rawRegion || "").trim()
    .replace(/ Область/g, " область")
    .replace(/ Край/g, " край")
    .replace(/ Республика/g, " республика")
    .replace(/ Автономный Округ/g, " автономный округ");
  if (!region || region.toLowerCase() === raw.toLowerCase()) return city;
  return city + ", " + region;
}

async function fetchJson(url, headers, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 10000);
  try {
    const res = await fetch(url, { headers: Object.assign({ "Accept-Language": "ru" }, headers || {}), signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function nominatimCity(index) {
  const url = "https://nominatim.openstreetmap.org/search?postalcode=" + encodeURIComponent(index) +
    "&country=Russia&format=jsonv2&addressdetails=1&limit=1&accept-language=ru";
  const data = await fetchJson(url, { "User-Agent": "Konverty/1.1 (Windows app; local address-label printer)" }, 10000);
  if (!Array.isArray(data) || !data.length) return null;
  const addr = data[0] && data[0].address;
  if (!addr || typeof addr !== "object") return null;
  const keys = ["city", "town", "village", "municipality", "hamlet"];
  const city = keys.map(k => addr[k]).find(v => typeof v === "string" && v.trim());
  if (!city) return null;
  return formatCity(city, addr.state || "");
}

async function zippopotamCity(index) {
  const data = await fetchJson("https://api.zippopotam.us/ru/" + encodeURIComponent(index),
    { "User-Agent": "Konverty/1.1 (Windows app)" }, 8000);
  const places = data && Array.isArray(data.places) ? data.places : null;
  if (!places || !places.length) return null;
  let name = String(places[0]["place name"] || "").trim();
  if (!name) return null;
  name = name.replace(/\s+\d+$/, "");
  return formatCity(name, places[0].state || "");
}

async function lookupCity(rawIndex) {
  const idx = String(rawIndex || "").replace(/\D/g, "");
  if (idx.length !== 6) return { ok: false, city: null };
  loadCityCache();
  if (cityCache.map[idx]) return { ok: true, city: cityCache.map[idx], cached: true };
  let city = await nominatimCity(idx);
  if (!city) city = await zippopotamCity(idx);
  if (!city) return { ok: false, city: null };
  storeCity(idx, city);
  return { ok: true, city };
}

// ---------- отслеживание ----------

function loadParcels() {
  const data = readJson(FILES.tracking, { parcels: [] });
  const list = Array.isArray(data) ? data : (Array.isArray(data.parcels) ? data.parcels : []);
  return list.filter(p => p && typeof p.barcode === "string").map(p => ({
    barcode: p.barcode,
    addedAt: p.addedAt || new Date().toISOString(),
    statusTitle: p.statusTitle || null,
    statusCode: p.statusCode || null,
    statusDate: p.statusDate || null,
    acceptedAt: p.acceptedAt || null,
    sender: p.sender || null,
    recipient: p.recipient || null,
    indexTo: p.indexTo || null,
    weight: typeof p.weight === "number" ? p.weight : null,
    lastCheckedAt: p.lastCheckedAt || null,
    lastError: p.lastError || null
  }));
}

function saveParcels(list) {
  writeJsonAtomic(FILES.tracking, { parcels: Array.isArray(list) ? list : [] });
  return true;
}

async function fetchParcel(barcode) {
  const token = loadSettings().token;
  try {
    const detail = await tracking.fetchTracking(token, barcode);
    return { ok: true, detail, summary: tracking.summarize(detail), checkedAt: new Date().toISOString() };
  } catch (e) {
    const msg = e && e.userMessage ? e.userMessage : String(e && e.message ? e.message : e);
    return { ok: false, error: msg, checkedAt: new Date().toISOString() };
  }
}

// ---------- экспорт / импорт контактов и истории ----------

function contactKey(c) {
  return [c.name, c.index, c.city, c.street, c.unit].join("\u001f");
}

function historyKey(e) {
  return [e.date, e.action, contactKey(e.sender), contactKey(e.recipient)].join("|");
}

function sameFields(a, b) {
  return a.name === b.name && a.index === b.index && a.city === b.city &&
    a.street === b.street && a.unit === b.unit;
}

function mergeContacts(incoming, list) {
  let added = 0, updated = 0;
  for (const raw of incoming) {
    const c = cleanContact(raw);
    if (isEmptyContact(c)) continue;
    const i = list.findIndex(x => x.id === c.id);
    if (i >= 0) {
      if (!sameFields(list[i], c)) { list[i] = c; updated++; }
    } else if (list.some(x => sameFields(x, c))) {
      continue;
    } else {
      list.push(c);
      added++;
    }
  }
  return { added, updated };
}

async function exportBackup() {
  const df = new Date();
  const pad = n => String(n).padStart(2, "0");
  const stamp = df.getFullYear() + "-" + pad(df.getMonth() + 1) + "-" + pad(df.getDate());
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "Экспорт контактов и истории",
    defaultPath: path.join(app.getPath("documents"), "Авиапочта — данные " + stamp + ".json"),
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  try {
    const c = loadContacts();
    const history = loadHistory();
    const data = {
      format: "konverty-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      senders: c.senders,
      recipients: c.recipients,
      history
    };
    fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), "utf8");
    return {
      ok: true, path: res.filePath, senders: c.senders.length,
      recipients: c.recipients.length, history: history.length
    };
  } catch (e) {
    return { ok: false, error: "Не удалось экспортировать: " + (e && e.message ? e.message : String(e)) };
  }
}

async function importBackup() {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: "Импорт контактов и истории",
    properties: ["openFile"],
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
  try {
    const raw = fs.readFileSync(res.filePaths[0], "utf8");
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "Файл не похож на экспорт «Конвертов» — нужен JSON, сохранённый кнопкой «Экспорт…»." };
    }
    const hasContacts = Array.isArray(data.senders) || Array.isArray(data.recipients);
    if (!hasContacts) {
      return { ok: false, error: "Файл не похож на экспорт «Конвертов» — нужен JSON, сохранённый кнопкой «Экспорт…»." };
    }
    const store = loadContacts();
    const s = mergeContacts(Array.isArray(data.senders) ? data.senders : [], store.senders);
    const r = mergeContacts(Array.isArray(data.recipients) ? data.recipients : [], store.recipients);

    const history = loadHistory();
    const ids = new Set(history.map(e => e.id));
    const keys = new Set(history.map(historyKey));
    let addedHistory = 0;
    const incomingHistory = (Array.isArray(data.history) ? data.history : []).map(cleanHistoryEntry)
      .sort((a, b) => new Date(b.date) - new Date(a.date));
    for (const e of incomingHistory) {
      if (ids.has(e.id) || keys.has(historyKey(e))) continue;
      history.push(e);
      ids.add(e.id);
      keys.add(historyKey(e));
      addedHistory++;
    }
    if (addedHistory > 0) {
      history.sort((a, b) => new Date(b.date) - new Date(a.date));
      if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
    }
    if (s.added || s.updated || r.added || r.updated) saveContacts(store);
    if (addedHistory > 0) saveHistory(history);

    const msg = [
      "Импорт завершён.",
      "Отправители: +" + s.added + ", обновлено " + s.updated,
      "Получатели: +" + r.added + ", обновлено " + r.updated,
      "История отправок: +" + addedHistory
    ].join("\n");
    return { ok: true, message: msg, contacts: store, history };
  } catch (e) {
    return { ok: false, error: "Не удалось импортировать файл: " + (e && e.message ? e.message : String(e)) };
  }
}

// ---------- печать и PDF наклейки ----------

const PRINT_HTML = path.join(os.tmpdir(), "aviapochta-label-print.html");

async function withPrintWindow(html, fn) {
  fs.writeFileSync(PRINT_HTML, html, "utf8");
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  try {
    await win.loadFile(PRINT_HTML);
    // даём Chromium сверстать SVG и подгрузить системный Arial
    await new Promise(resolve => setTimeout(resolve, 250));
    return await fn(win);
  } finally {
    try { win.destroy(); } catch (e) { /* ignore */ }
  }
}

async function saveLabelPdf(html, suggestedName) {
  const defName = (String(suggestedName || "Наклейка на конверт").replace(/[\\/:*?"<>|]+/g, " ").trim() || "Наклейка на конверт") + ".pdf";
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "Сохранить наклейку в PDF",
    defaultPath: path.join(app.getPath("documents"), defName),
    filters: [{ name: "PDF", extensions: ["pdf"] }]
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  let pdf;
  try {
    pdf = await withPrintWindow(html, async win => {
      return await win.webContents.printToPDF({
        landscape: true,
        pageSize: "A4",
        printBackground: true,
        preferCSSPageSize: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0, marginType: "none" }
      });
    });
    fs.writeFileSync(res.filePath, pdf);
  } catch (e) {
    return { ok: false, error: "Не удалось сохранить PDF: " + (e && e.message ? e.message : String(e)) };
  }
  return { ok: true, path: res.filePath };
}

async function printLabel(html) {
  return await withPrintWindow(html, win => {
    return new Promise(resolve => {
      let settled = false;
      const done = (ok, reason) => { if (!settled) { settled = true; resolve({ ok, canceled: reason === "cancelled", error: ok ? null : reason }); } };
      try {
        win.webContents.print({ silent: false, printBackground: true, deviceName: "" }, (success, failureReason) => {
          if (success) done(true, null);
          else done(false, failureReason || "");
        });
      } catch (e) {
        done(false, (e && e.message) || String(e));
      }
    });
  });
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle("app:info", () => ({
    version: app.getVersion(), dataDir: DATA_DIR, platform: process.platform
  }));
  ipcMain.handle("app:openDataDir", () => { ensureDir(); shell.openPath(DATA_DIR); return true; });

  ipcMain.handle("contacts:load", () => loadContacts());
  ipcMain.handle("contacts:save", (_e, store) => {
    if (!store || typeof store !== "object") return { ok: false, error: "Некорректные данные контактов." };
    const lists = [].concat(store.senders || [], store.recipients || []);
    const cleaned = lists.map(cleanContact);
    for (const c of cleaned) {
      if (isEmptyContact(c)) continue;
      const err = validateContact(c);
      if (err) return { ok: false, error: err };
    }
    return saveContacts(store);
  });

  ipcMain.handle("history:load", () => ({ entries: loadHistory() }));
  ipcMain.handle("history:save", (_e, entries) => saveHistory(entries));

  ipcMain.handle("letters:load", () => ({ letters: loadLetters() }));
  ipcMain.handle("letters:save", (_e, letters) => saveLetters(letters));

  ipcMain.handle("settings:load", () => loadSettings());
  ipcMain.handle("settings:save", (_e, input) => saveSettings(input));

  ipcMain.handle("city:lookup", (_e, index) => lookupCity(index));

  ipcMain.handle("backup:export", () => exportBackup());
  ipcMain.handle("backup:import", () => importBackup());

  ipcMain.handle("tracking:load", () => ({ parcels: loadParcels() }));
  ipcMain.handle("tracking:save", (_e, parcels) => { saveParcels(parcels); return { ok: true }; });
  ipcMain.handle("tracking:fetch", (_e, barcode) => fetchParcel(String(barcode || "")));

  ipcMain.handle("label:pdf", (_e, payload) => saveLabelPdf(payload && payload.html, payload && payload.name));
  ipcMain.handle("label:print", (_e, payload) => printLabel(payload && payload.html));
}

// ---------- меню и окно ----------

function buildMenu() {
  const template = [
    {
      label: "Файл",
      submenu: [
        { label: "Открыть папку данных", click: () => { ensureDir(); shell.openPath(DATA_DIR); } },
        { type: "separator" },
        { label: "Выход", role: "quit" }
      ]
    },
    {
      label: "Правка",
      submenu: [
        { label: "Отменить", role: "undo" }, { label: "Повторить", role: "redo" },
        { type: "separator" },
        { label: "Вырезать", role: "cut" }, { label: "Копировать", role: "copy" },
        { label: "Вставить", role: "paste" }, { label: "Выделить всё", role: "selectAll" }
      ]
    },
    {
      label: "Вид",
      submenu: [
        { label: "Обновить", role: "reload" },
        { label: "Изменить масштаб", role: "resetZoom" },
        { type: "separator" },
        { label: "Инструменты разработчика", role: "toggleDevTools" },
        { label: "Во весь экран", role: "togglefullscreen" }
      ]
    },
    {
      label: "Справка",
      submenu: [
        {
          label: "Где взять токен API",
          click: () => shell.openExternal("https://otpravka.pochta.ru/new/settings")
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1060,
    minHeight: 720,
    title: "Авиапочта",
    icon: path.join(__dirname, "build", "icon.png"),
    backgroundColor: "#f3f5f9",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, "ui", "index.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    ensureDir();
    registerIpc();
    buildMenu();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}

// Экспорт чистых функций для локальных тестов (dev/test-main.js)
module.exports = {
  parseAddress, cleanContact, validateContact, isEmptyContact,
  formatCity, lookupCity, loadCityCache,
  loadContacts, saveContacts, loadHistory, saveHistory, loadLetters, saveLetters,
  mergeContacts, historyKey, cleanHistoryEntry
};
