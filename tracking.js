/* Клиент и разбор ответа API отслеживания Почты России.
 * Перенесено с нативной версии для macOS (Tracking.swift): тот же endpoint,
 * те же правила проверки трек-номера, тот же разбор ответа. */
"use strict";

const https = require("https");

const ENDPOINT = "https://postapi.pochta.ru/tracking/api/external/v1/info";

// ---------- проверка трек-номера ----------

function normalize(raw) {
  return String(raw || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/** Текст ошибки или null, если трек-номер корректен. */
function validate(code) {
  if (!code) return "Введите трек-номер.";
  if (code.length === 14 && /^\d{14}$/.test(code)) return null;
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) return null;
  return "Трек-номер должен состоять из 14 цифр (внутрироссийский) или 13 символов вида RA123456789RU (международный).";
}

// ---------- разбор ответа ----------

function str(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function int(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return parseInt(v, 10);
  return null;
}

function parseDate(s) {
  const t = String(s || "").trim();
  if (!t) return null;
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Ищет объект отправления в произвольной обёртке ответа. */
function findItem(node) {
  if (Array.isArray(node)) {
    for (const el of node) {
      const found = findItem(el);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if ("trackingItemOperationGroupStatuses" in node || "barcode" in node) return node;
  for (const key of ["trackingItem", "item", "items", "result", "data"]) {
    if (key in node) {
      const found = findItem(node[key]);
      if (found) return found;
    }
  }
  return null;
}

function emptyDetail(barcode) {
  return {
    barcode: barcode || "", mailTypeText: "", mailCtgText: "", mailRankText: "",
    weight: null, sender: "", recipient: "", indexTo: "", indexFrom: "",
    originCity: "", destinationCity: "", groups: []
  };
}

function parseDetail(data, barcode) {
  let root;
  const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data || "");
  try {
    root = JSON.parse(text);
  } catch (e) {
    throw new TrackingError("parsing", "Не удалось разобрать ответ сервиса: " + text.slice(0, 300));
  }
  const dict = findItem(root);
  if (!dict) return emptyDetail(barcode);

  const p = emptyDetail(str(dict.barcode) || barcode);
  p.mailTypeText = str(dict.mailTypeText);
  p.mailCtgText = str(dict.mailCtgText);
  p.mailRankText = str(dict.mailRankText);
  p.weight = int(dict.weight);
  p.sender = str(dict.sender);
  p.recipient = str(dict.recipient);
  p.indexTo = str(dict.indexTo);
  p.indexFrom = str(dict.indexFrom);
  p.originCity = str(dict.originCityName);
  p.destinationCity = str(dict.destinationCityName);

  const rawGroups = Array.isArray(dict.trackingItemOperationGroupStatuses) ? dict.trackingItemOperationGroupStatuses : [];
  p.groups = [];
  for (const gd of rawGroups) {
    if (!gd || typeof gd !== "object") continue;
    const rawEvents = Array.isArray(gd.originTrackingHistoryItems) ? gd.originTrackingHistoryItems : [];
    const events = [];
    for (const ed of rawEvents) {
      if (!ed || typeof ed !== "object") continue;
      const status = str(ed.humanStatus);
      const opStatus = str(ed.humanOperationStatus);
      if (!status && !opStatus) continue;
      events.push({
        date: parseDate(ed.date),
        humanStatus: status || opStatus,
        operationStatus: opStatus || null,
        city: str(ed.cityName),
        index: str(ed.index),
        description: str(ed.description),
        weight: int(ed.weight)
      });
    }
    const title = str(gd.title);
    const code = str(gd.code);
    const eventDates = events.map(e => e.date).filter(Boolean).sort();
    const date = parseDate(gd.date) || (eventDates.length ? eventDates[eventDates.length - 1] : null);
    if (!title && !events.length) continue;
    p.groups.push({
      title: title || (events.length ? events[0].humanStatus : ""),
      code, date,
      direction: str(gd.direction),
      future: !!gd.future,
      events
    });
  }
  return p;
}

function allEvents(detail) {
  if (!detail || !detail.groups) return [];
  const evs = [];
  detail.groups.forEach(g => (g.events || []).forEach(e => evs.push(e)));
  evs.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  return evs;
}

/** Дата приёма в отделении связи: ищем операцию приёма, иначе самое раннее событие. */
function acceptedAt(detail) {
  const evs = allEvents(detail);
  const isAccept = e => {
    const human = (e.humanStatus || "").toLowerCase();
    const op = (e.operationStatus || "").toLowerCase();
    return human.includes("принято в отделении") || human.includes("принято в месте приема")
      || human.includes("принято в опс") || op === "прием" || op === "приём";
  };
  const acc = evs.filter(isAccept).map(e => e.date).filter(Boolean).sort();
  if (acc.length) return acc[0];
  const dates = evs.map(e => e.date).filter(Boolean).sort();
  return dates.length ? dates[0] : null;
}

/** Текущая группа: последняя не «будущая». */
function currentGroup(detail) {
  if (!detail || !detail.groups || !detail.groups.length) return null;
  const past = detail.groups.filter(g => !g.future);
  return past.length ? past[past.length - 1] : detail.groups[0] || null;
}

// ---------- ошибки ----------

class TrackingError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status || null;
  }
  get userMessage() {
    return this.message;
  }
}

// ---------- HTTP ----------

function httpGet(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: "GET", headers }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) }));
      res.on("error", e => reject(e));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("превышено время ожидания ответа (25 с)")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * Запрашивает сведения по трек-номеру.
 * barcodeList сначала передаётся параметром запроса, как описано в методичке;
 * если сервис его не принимает (400/422) — тем же именем в заголовке.
 */
async function fetchTracking(token, barcode) {
  const clean = String(token || "").trim();
  if (!clean) {
    throw new TrackingError("noToken", "Не задан токен API. Вставьте его в поле «Токен API» в разделе «Отслеживание».");
  }
  const send = async headerStyle => {
    const url = ENDPOINT + "?language=RU" + (headerStyle ? "" : "&barcodeList=" + encodeURIComponent(barcode));
    const headers = {
      "Authorization": "ApiKey " + clean,
      "Content-Type": "application/json",
      "Accept": "application/json"
    };
    if (headerStyle) headers["barcodeList"] = barcode;
    let res;
    try {
      res = await httpGet(url, headers, 25000);
    } catch (e) {
      throw new TrackingError("network", "Нет связи с сервисом отслеживания: " + (e && e.message ? e.message : String(e)));
    }
    const body = res.body.toString("utf8");
    if (res.status === 401 || res.status === 403) {
      let s = "Токен не принят сервисом (HTTP " + res.status + "). Проверьте токен в настройках личного кабинета Почты России.";
      if (body) s += " Ответ: " + body.slice(0, 200);
      throw new TrackingError("unauthorized", s, res.status);
    }
    if (res.status < 200 || res.status >= 300) {
      let s = "Сервис отслеживания вернул ошибку HTTP " + res.status + ".";
      if (body) s += " Ответ: " + body.slice(0, 200);
      throw new TrackingError("http", s, res.status);
    }
    return parseDetail(res.body, barcode);
  };

  try {
    return await send(false);
  } catch (e) {
    if (e instanceof TrackingError && e.kind === "http" && (e.status === 400 || e.status === 422)) {
      return await send(true);
    }
    throw e;
  }
}

/** Сводка для списка отправлений по разобранному ответу. */
function summarize(detail) {
  const cur = currentGroup(detail);
  const evs = allEvents(detail);
  return {
    statusTitle: cur ? cur.title : null,
    statusCode: cur ? cur.code : null,
    statusDate: cur && cur.date ? cur.date : (evs.length ? evs[0].date : null),
    acceptedAt: acceptedAt(detail),
    sender: detail.sender || null,
    recipient: detail.recipient || null,
    indexTo: detail.indexTo || null,
    weight: detail.weight === null || detail.weight === undefined ? null : detail.weight
  };
}

module.exports = {
  ENDPOINT, normalize, validate, parseDetail, allEvents, acceptedAt,
  currentGroup, fetchTracking, summarize, TrackingError
};
