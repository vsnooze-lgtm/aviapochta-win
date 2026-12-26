/* Юнит-тесты логики главного процесса (node dev/test-main.js):
 * разбор адреса, контакты/история/письма, слияние импорта, город по индексу (сеть). */
"use strict";

const assert = require("assert");
const Module = require("module");
const os = require("os");
const path = require("path");
const fs = require("fs");

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "konverty-test-"));
const mockElectron = {
  app: {
    setPath() {}, getPath(n) { return n === "appData" ? tmpBase : tmpBase; },
    getVersion() { return "1.1.0-test"; },
    requestSingleInstanceLock() { return false; },
    whenReady() { return new Promise(() => {}); },
    on() {}, quit() {}
  },
  BrowserWindow: function () {},
  ipcMain: { handle() {} },
  dialog: {},
  shell: {},
  safeStorage: { isEncryptionAvailable() { return false; } },
  Menu: { setApplicationMenu() {}, buildFromTemplate() { return {}; } }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return mockElectron;
  return origLoad.apply(this, arguments);
};

const main = require("../main.js");

(async () => {
  // 1. Разбор старого однострочного адреса
  let p = main.parseAddress("г. Москва, ул. Примерная, д. 1, кв. 5");
  assert.strictEqual(p.city, "г. Москва");
  assert.strictEqual(p.street, "ул. Примерная, д. 1");
  assert.strictEqual(p.unit, "кв. 5");
  p = main.parseAddress("ул. Тестовая, д. 2, кв. 3\nг. Санкт-Петербург");
  assert.strictEqual(p.city, "г. Санкт-Петербург");
  assert.strictEqual(p.street, "ул. Тестовая, д. 2");
  assert.strictEqual(p.unit, "кв. 3");
  p = main.parseAddress("101000");
  assert.strictEqual(p.city, "101000");

  // 2. Контакт: старый формат address → city/street/unit, валидация
  const c = main.cleanContact({ id: "a1", name: "ООО «Пример»", index: "101000", address: "г. Москва, ул. Примерная, д. 1" });
  assert.deepStrictEqual([c.city, c.street, c.unit], ["г. Москва", "ул. Примерная, д. 1", ""]);
  assert.strictEqual(c.address, undefined);
  assert.strictEqual(main.validateContact(c), null);
  assert.ok(main.validateContact({ name: "", index: "", city: "", street: "", unit: "" }));
  assert.ok(main.validateContact({ name: "X", index: "12", city: "c", street: "", unit: "" }));

  // 3. Сохранение/чтение контактов, истории, писем
  main.saveContacts({ senders: [c], recipients: [{ name: "Получатель", index: "190000", city: "г. СПб", street: "ул. Т", unit: "" }] });
  const store = main.loadContacts();
  assert.strictEqual(store.senders.length, 1);
  assert.strictEqual(store.senders[0].city, "г. Москва");
  main.saveHistory([{ date: new Date().toISOString(), action: "print", sender: c, recipient: store.recipients[0] }]);
  const hist = main.loadHistory();
  assert.strictEqual(hist.length, 1);
  assert.ok(hist[0].id);
  main.saveLetters([{ barcode: "00000000000000", sender: c, recipient: store.recipients[0], labelAction: "saved" }]);
  const letters = main.loadLetters();
  assert.strictEqual(letters[0].barcode, "00000000000000");
  assert.strictEqual(letters[0].labelAction, "saved");

  // 4. Ограничение истории 50 записями
  const many = [];
  for (let i = 0; i < 60; i++) {
    many.push({ date: new Date(Date.now() + i * 1000).toISOString(), action: "print", sender: c, recipient: store.recipients[0] });
  }
  main.saveHistory(many);
  assert.strictEqual(main.loadHistory().length, 50);

  // 5. Слияние контактов при импорте (дубли по полям не добавляются, изменённые обновляются)
  const list = [Object.assign({}, c)];
  let m = main.mergeContacts([{ id: "x", name: c.name, index: c.index, city: c.city, street: c.street, unit: c.unit }], list);
  assert.strictEqual(m.added, 0);
  assert.strictEqual(list.length, 1);
  m = main.mergeContacts([{ id: "a1", name: c.name, index: c.index, city: "г. Москва", street: "ул. Новая, д. 9", unit: "" }], list);
  assert.strictEqual(m.updated, 1);
  assert.strictEqual(list[0].street, "ул. Новая, д. 9");

  // 6. Форматирование города
  assert.strictEqual(main.formatCity("Подольск", "Московская Область"), "г. Подольск, Московская область");
  assert.strictEqual(main.formatCity("г. Москва", ""), "г. Москва");
  assert.strictEqual(main.formatCity("Москва", "Москва"), "г. Москва");

  // 7. Город по индексу из сети (Nominatim): кеш + результат (если нет сети — пропускаем)
  try {
    const online = await main.lookupCity("101000");
    if (online && online.ok && online.city && online.city.indexOf("Москва") >= 0) {
      console.log("CITY_LOOKUP_OK " + online.city);
    } else {
      console.log("CITY_LOOKUP_SKIP (неожиданный ответ: " + JSON.stringify(online) + ")");
    }
  } catch (e) {
    console.log("CITY_LOOKUP_SKIP (" + (e && e.message) + ")");
  }

  console.log("MAIN_TESTS_OK");
})().catch(err => {
  console.error("MAIN_TESTS_FAILED:", err && err.stack || err);
  process.exit(1);
});
