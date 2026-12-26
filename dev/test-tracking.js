/* Юнит-проверка разбора ответа API и правил трек-номеров (node dev/test-tracking.js). */
"use strict";

const assert = require("assert");
const path = require("path");
const t = require(path.join(__dirname, "..", "tracking.js"));

// --- проверка и нормализация трек-номеров ---
assert.strictEqual(t.normalize("  ra123456789ru "), "RA123456789RU");
assert.strictEqual(t.normalize("101000 123456 78"), "10100012345678");
assert.strictEqual(t.validate("10100012345678"), null);
assert.strictEqual(t.validate("RA123456789RU"), null);
assert.ok(t.validate("12345"));
assert.ok(t.validate("RA123456789RB1"));
assert.ok(t.validate(""));

// --- разбор ответа: массив с одной группой и событиями ---
const fixture = [{
  barcode: "10100012345678",
  mailTypeText: "Посылка",
  mailCtgText: "С объявленной ценностью",
  mailRankText: "1 класс",
  weight: "1500",
  sender: "ООО «Пример»",
  recipient: "Иванова А.С.",
  indexFrom: "101000",
  indexTo: "190000",
  originCityName: "Москва",
  destinationCityName: "Санкт-Петербург",
  trackingItemOperationGroupStatuses: [
    {
      title: "В пути до получателя",
      code: "TRANSIT",
      date: "2026-12-20T10:00:00.000Z",
      direction: "forward",
      future: false,
      originTrackingHistoryItems: [
        { humanStatus: "Принято в отделении связи", humanOperationStatus: "Прием", date: "2026-12-18T08:15:00.000Z", cityName: "Москва", index: "101000", description: "" },
        { humanStatus: "Покинуло сортировочный центр", humanOperationStatus: "Обработка", date: "2026-12-19T21:40:00+03:00", cityName: "Москва", index: "101000", description: "Вес 1,5 кг" }
      ]
    },
    {
      title: "Ожидает отправки из ОПС",
      code: "FUTURE",
      future: true,
      originTrackingHistoryItems: [
        { humanStatus: "Ожидает отправки", humanOperationStatus: "Обработка", date: "2026-12-22T09:00:00.000Z", cityName: "Санкт-Петербург", index: "190000" }
      ]
    }
  ]
}];

const detail = t.parseDetail(Buffer.from(JSON.stringify(fixture)), "10100012345678");
assert.strictEqual(detail.barcode, "10100012345678");
assert.strictEqual(detail.mailTypeText, "Посылка");
assert.strictEqual(detail.weight, 1500);
assert.strictEqual(detail.originCity, "Москва");
assert.strictEqual(detail.groups.length, 2);
assert.strictEqual(detail.groups[0].events.length, 2);
assert.strictEqual(detail.groups[1].future, true);

assert.strictEqual(t.currentGroup(detail).title, "В пути до получателя");
assert.strictEqual(t.acceptedAt(detail), "2026-12-18T08:15:00.000Z");

const s = t.summarize(detail);
assert.strictEqual(s.statusTitle, "В пути до получателя");
assert.strictEqual(s.statusCode, "TRANSIT");
assert.strictEqual(s.acceptedAt, "2026-12-18T08:15:00.000Z");
assert.strictEqual(s.recipient, "Иванова А.С.");
assert.strictEqual(s.weight, 1500);

// --- пустой ответ: операций ещё нет ---
const empty = t.parseDetail(Buffer.from("[]"), "10100012345678");
assert.strictEqual(empty.groups.length, 0);
assert.strictEqual(empty.barcode, "10100012345678");
assert.strictEqual(t.acceptedAt(empty), null);

// --- обёртка {"trackingItem": {...}} ---
const wrapped = t.parseDetail(Buffer.from(JSON.stringify({ trackingItem: fixture[0] })), "10100012345678");
assert.strictEqual(wrapped.groups.length, 2);

// --- нет операции «приём» → берём самую раннюю дату ---
const noAccept = t.parseDetail(Buffer.from(JSON.stringify([{
  barcode: "10100012345678", trackingItemOperationGroupStatuses: [{
    title: "В пути", code: "T",
    originTrackingHistoryItems: [
      { humanStatus: "Обработка", date: "2026-12-19T10:00:00.000Z" },
      { humanStatus: "Обработка", date: "2026-12-18T10:00:00.000Z" }
    ]
  }]
}])), "10100012345678");
assert.strictEqual(t.acceptedAt(noAccept), "2026-12-18T10:00:00.000Z");

// --- ошибка разбора ---
assert.throws(() => t.parseDetail(Buffer.from("<html>502</html>"), "10100012345678"), /разобрать ответ/);

console.log("TRACKING_TESTS_OK");
