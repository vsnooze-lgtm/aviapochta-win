/* Заглушка моста для локального смоук-теста интерфейса вне Windows:
 * данные лежат в памяти, печать/PDF подменены записью в файлы dev/out. */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const senders = [
  { id: "s1", name: "ООО «Пример»", index: "101000", city: "г. Москва", street: "ул. Примерная, д. 1", unit: "" },
  { id: "s2", name: "Бюро «Тест»", index: "190000", city: "г. Санкт-Петербург", street: "ул. Тестовая, д. 2", unit: "кв. 3" }
];
const recipients = [
  { id: "r1", name: "Бюро «Образец»", index: "190000", city: "г. Санкт-Петербург", street: "ул. Тестовая, д. 2", unit: "кв. 3" },
  { id: "r2", name: "ООО «Получатель»", index: "101000", city: "г. Москва", street: "ул. Примерная, д. 1", unit: "" }
];

let token = "demo-token";
let parcels = [{
  barcode: "00000000000000", addedAt: "2026-12-18T08:15:00.000Z",
  statusTitle: "В пути до получателя", statusCode: "TRANSIT", statusDate: "2026-12-20T10:00:00.000Z",
  acceptedAt: "2026-12-18T08:15:00.000Z", sender: "ООО «Пример»", recipient: "Иванова А.С.",
  indexTo: "190000", weight: 1500, lastCheckedAt: "2026-12-20T12:00:00.000Z", lastError: null
}];
let history = [{
  id: "h1", date: "2026-12-18T09:00:00.000Z", action: "print",
  sender: { id: "s1", name: "ООО «Пример»", index: "101000", city: "г. Москва", street: "ул. Примерная, д. 1", unit: "" },
  recipient: { id: "r1", name: "Бюро «Образец»", index: "190000", city: "г. Санкт-Петербург", street: "ул. Тестовая, д. 2", unit: "кв. 3" }
}];
let letters = [{
  id: "l1", createdAt: "2026-12-18T09:00:00.000Z", barcode: "00000000000000",
  sender: { id: "s1", name: "ООО «Пример»", index: "101000", city: "г. Москва", street: "ул. Примерная, д. 1", unit: "" },
  recipient: { id: "r1", name: "Бюро «Образец»", index: "190000", city: "г. Санкт-Петербург", street: "ул. Тестовая, д. 2", unit: "кв. 3" },
  labelDate: "2026-12-18T09:00:00.000Z", labelAction: "print"
}];

const detailFixture = {
  barcode: "00000000000000", mailTypeText: "Посылка", mailCtgText: "С объявленной ценностью",
  mailRankText: "1 класс", weight: 1500, sender: "ООО «Пример»", recipient: "Иванова А.С.",
  indexFrom: "101000", indexTo: "190000", originCity: "Москва", destinationCity: "Санкт-Петербург",
  groups: [
    {
      title: "В пути до получателя", code: "TRANSIT", date: "2026-12-20T10:00:00.000Z", direction: "forward", future: false,
      events: [
        { date: "2026-12-19T18:40:00.000Z", humanStatus: "Покинуло сортировочный центр", operationStatus: "Обработка", city: "Москва", index: "101000", description: "Вес 1,5 кг", weight: 1500 },
        { date: "2026-12-18T08:15:00.000Z", humanStatus: "Принято в отделении связи", operationStatus: "Прием", city: "Москва", index: "101000", description: "", weight: null }
      ]
    }
  ]
};

contextBridge.exposeInMainWorld("konverty", {
  info: () => Promise.resolve({ version: "1.1.1", dataDir: "C:\\Users\\test\\AppData\\Roaming\\Aviapochta", platform: "win32" }),
  openDataDir: () => Promise.resolve(true),
  loadContacts: () => Promise.resolve({ senders, recipients }),
  saveContacts: () => Promise.resolve({ ok: true }),
  loadHistory: () => Promise.resolve({ entries: history }),
  saveHistory: e => { history = e || []; return Promise.resolve({ ok: true }); },
  loadLetters: () => Promise.resolve({ letters }),
  saveLetters: l => { letters = l || []; return Promise.resolve({ ok: true }); },
  loadSettings: () => Promise.resolve({ token }),
  saveSettings: s => { token = (s && s.token) || ""; return Promise.resolve({ token }); },
  lookupCity: index => Promise.resolve(index === "101000"
    ? { ok: true, city: "г. Москва" }
    : (index === "190000" ? { ok: true, city: "г. Санкт-Петербург" } : { ok: false, city: null })),
  exportBackup: () => Promise.resolve({ ok: true, path: "C:\\Users\\test\\Documents\\backup.json", senders: senders.length, recipients: recipients.length, history: history.length }),
  importBackup: () => Promise.resolve({ ok: false, canceled: true }),
  loadTracking: () => Promise.resolve({ parcels }),
  saveTracking: p => { parcels = p || []; return Promise.resolve({ ok: true }); },
  fetchTracking: () => Promise.resolve({
    ok: true, detail: detailFixture, checkedAt: "2026-12-20T12:00:00.000Z",
    summary: { statusTitle: "В пути до получателя", statusCode: "TRANSIT", statusDate: "2026-12-20T10:00:00.000Z", acceptedAt: "2026-12-18T08:15:00.000Z", sender: "ООО «Пример»", recipient: "Иванова А.С.", indexTo: "190000", weight: 1500 }
  }),
  exportPdf: payload => ipcRenderer.invoke("smoke:pdf", payload),
  printLabel: () => Promise.resolve({ ok: true })
});
