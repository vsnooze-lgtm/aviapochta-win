/* Интерфейс «Авиапочта» для Windows: вкладки «Наклейка» и «Отслеживание».
 * Функциональность соответствует нативной версии для macOS 1.4.2:
 * структурированные контакты (индекс/город/улица/кв.), определение города по индексу,
 * «История отправок» с сохранёнными письмами и привязкой трек-номера, экспорт/импорт.
 * Вся работа с файлами, сетью и печатью — через window.konverty (preload.js). */
(function () {
  "use strict";

  var api = window.konverty;

  var state = {
    senders: [],
    recipients: [],
    senderId: null,
    recipientId: null,
    token: "",
    parcels: [],
    details: {},
    selectedId: null,      // "letter:<id>" | "parcel:<barcode>"
    loading: {},
    history: [],
    letters: [],
    sortMode: "lastEventNewest",
    tab: "label"
  };

  var $ = function (id) { return document.getElementById(id); };

  function newId() {
    return crypto.randomUUID ? crypto.randomUUID() : "c" + Date.now() + Math.random().toString(16).slice(2);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  var toastTimer = null;
  function toast(text) {
    var el = $("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 3200);
  }

  // ---------- даты ----------
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtDate(iso, short) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var date = pad(d.getDate()) + "." + pad(d.getMonth() + 1) + "." + d.getFullYear();
    var time = pad(d.getHours()) + ":" + pad(d.getMinutes());
    return short ? pad(d.getDate()) + "." + pad(d.getMonth() + 1) + ", " + time : date + " " + time;
  }
  function fmtWeight(g) {
    if (g === null || g === undefined) return "";
    return g >= 1000 ? (g / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " кг" : g + " г";
  }

  // ---------- вкладки ----------
  function switchTab(tab) {
    state.tab = tab;
    $("tab-label").hidden = tab !== "label";
    $("tab-track").hidden = tab !== "track";
    $("tabBtn-label").classList.toggle("active", tab === "label");
    $("tabBtn-track").classList.toggle("active", tab === "track");
    if (tab === "label") fitPreview();
  }

  // ---------- контакты ----------
  function selectedSender() { return state.senders.find(function (c) { return c.id === state.senderId; }) || null; }
  function selectedRecipient() { return state.recipients.find(function (c) { return c.id === state.recipientId; }) || null; }

  /** Адрес в одну строку для карточек и истории. */
  function contactAddressInline(c) {
    if (!c) return "";
    var streetLine = String(c.street || "").trim();
    var u = String(c.unit || "").trim();
    if (u) streetLine = streetLine ? streetLine + ", " + u : u;
    return [streetLine, String(c.city || "").trim()].filter(Boolean).join(", ");
  }

  /** Адрес в две строки для карточки контакта. */
  function contactLines(c) {
    if (!c) return "";
    var streetLine = String(c.street || "").trim();
    var u = String(c.unit || "").trim();
    if (u) streetLine = streetLine ? streetLine + ", " + u : u;
    return [streetLine, String(c.city || "").trim()].filter(Boolean).join("\n");
  }

  function sameFields(a, b) {
    return a.name === b.name && a.index === b.index && a.city === b.city &&
      a.street === b.street && a.unit === b.unit;
  }

  function renderList(kind) {
    var list = kind === "sender" ? state.senders : state.recipients;
    var sel = kind === "sender" ? state.senderId : state.recipientId;
    var box = $("list-" + kind);
    if (!list.length) {
      box.innerHTML = '<div class="empty-note">' +
        (kind === "sender" ? "Добавьте отправителя — его данные печатаются сверху слева." : "Добавьте получателя — его данные печатаются снизу справа.") +
        "</div>";
      return;
    }
    box.innerHTML = list.map(function (c) {
      return '<div class="contact-card' + (c.id === sel ? " selected" : "") + '" data-kind="' + kind + '" data-id="' + esc(c.id) + '">' +
        '<div class="card-actions">' +
        '<button class="icon-btn" title="Изменить" data-act="edit" data-kind="' + kind + '" data-id="' + esc(c.id) + '">✎</button>' +
        '<button class="icon-btn danger" title="Удалить" data-act="del" data-kind="' + kind + '" data-id="' + esc(c.id) + '">✕</button>' +
        "</div>" +
        '<div class="contact-name">' + esc(c.name) + "</div>" +
        '<div class="contact-addr">' + esc(contactLines(c)) + "</div>" +
        (c.index ? '<div class="contact-index">' + esc(c.index) + "</div>" : "") +
        "</div>";
    }).join("");
  }

  function renderContacts() {
    renderList("sender");
    renderList("recipient");
    renderHistory();
    renderPreview();
  }

  function persistContacts() {
    return api.saveContacts({ senders: state.senders, recipients: state.recipients });
  }

  function selectContact(kind, id) {
    if (kind === "sender") { state.senderId = id; try { localStorage.setItem("konverty.senderId", id || ""); } catch (e) {} }
    else { state.recipientId = id; try { localStorage.setItem("konverty.recipientId", id || ""); } catch (e) {} }
    renderContacts();
  }

  // ---------- диалог контакта ----------
  var dialogKind = null;
  var dialogEditingId = null;
  var citySeq = 0;
  var cityAutoValue = "";
  var cityLookupTimer = null;

  function setCityHint(text, cls) {
    var el = $("cityHint");
    el.textContent = text || "";
    el.className = "city-hint" + (cls ? " " + cls : "");
  }

  function openContactDialog(kind, existing) {
    dialogKind = kind;
    dialogEditingId = existing ? existing.id : null;
    cityAutoValue = "";
    citySeq++;
    clearTimeout(cityLookupTimer);
    var isSender = kind === "sender";
    $("contactDialogTitle").textContent = (existing ? "Изменить " : "Добавить ") + (isSender ? "отправителя" : "получателя");
    $("contactNameLabel").textContent = isSender ? "От кого (имя или организация)" : "Кому (имя или организация)";
    $("contactStreetLabel").textContent = isSender ? "Откуда: улица, дом" : "Куда: улица, дом";
    $("contactName").value = existing ? existing.name : "";
    $("contactIndex").value = existing ? existing.index : "";
    $("contactCity").value = existing ? existing.city : "";
    $("contactStreet").value = existing ? existing.street : "";
    $("contactUnit").value = existing ? existing.unit : "";
    $("contactError").textContent = "";
    setCityHint("", "");
    $("contactDialog").showModal();
    $("contactName").focus();
  }

  function lookupCityForDialog(rawIndex) {
    var idx = String(rawIndex || "").replace(/\D/g, "");
    if (idx.length !== 6) { citySeq++; setCityHint("", ""); return; }
    var seq = ++citySeq;
    setCityHint("Определяю город по индексу…", "");
    api.lookupCity(idx).then(function (res) {
      if (seq !== citySeq) return;
      var cityInput = $("contactCity");
      var current = cityInput.value.trim();
      if (res && res.ok && res.city) {
        if (!current || current === cityAutoValue) {
          cityInput.value = res.city;
          cityAutoValue = res.city;
        }
        setCityHint("Город определён по индексу.", "ok");
      } else {
        setCityHint("Индекс не найден в базе — впишите город вручную", "err");
      }
    }).catch(function () {
      if (seq !== citySeq) return;
      setCityHint("Не удалось определить город — впишите его вручную", "err");
    });
  }

  $("contactIndex").addEventListener("input", function () {
    var el = $("contactIndex");
    var digits = el.value.replace(/\D/g, "").slice(0, 6);
    if (el.value !== digits) el.value = digits;
    clearTimeout(cityLookupTimer);
    if (digits.length === 6) {
      cityLookupTimer = setTimeout(function () { lookupCityForDialog(digits); }, 350);
    } else {
      citySeq++;
      setCityHint("", "");
    }
  });

  $("contactCity").addEventListener("input", function () {
    if ($("contactCity").value.trim() !== cityAutoValue) cityAutoValue = "";
  });

  $("contactForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var name = $("contactName").value.trim();
    var index = $("contactIndex").value.replace(/\D/g, "").slice(0, 6);
    var city = $("contactCity").value.trim();
    var street = $("contactStreet").value.trim();
    var unit = $("contactUnit").value.trim();
    if (!name) { $("contactError").textContent = "Укажите имя или организацию."; return; }
    if (index && index.length !== 6) { $("contactError").textContent = "Индекс должен состоять из 6 цифр (или оставьте поле пустым)."; return; }
    if (!city && !street) { $("contactError").textContent = "Укажите город или улицу — хотя бы одно поле адреса."; return; }

    var list = dialogKind === "sender" ? state.senders : state.recipients;
    var id = dialogEditingId || newId();
    var contact = { id: id, name: name, index: index, city: city, street: street, unit: unit };
    var idx = list.findIndex(function (c) { return c.id === id; });
    var backup = list.slice();
    var kindAtSave = dialogKind;
    if (idx >= 0) list[idx] = contact; else list.push(contact);

    persistContacts().then(function (res) {
      if (res && res.ok === false) {
        if (kindAtSave === "sender") state.senders = backup; else state.recipients = backup;
        $("contactError").textContent = res.error || "Не удалось сохранить контакт.";
        renderContacts();
        return;
      }
      $("contactDialog").close();
      selectContact(kindAtSave, id);
      toast("Контакт сохранён.");
    });
  });

  $("contactCancel").addEventListener("click", function () { $("contactDialog").close(); });
  $("contactDialog").addEventListener("click", function (ev) {
    if (ev.target === $("contactDialog")) $("contactDialog").close();
  });

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("[data-act]");
    if (t) {
      ev.stopPropagation();
      var kind = t.dataset.kind;
      var list = kind === "sender" ? state.senders : state.recipients;
      var c = list.find(function (x) { return x.id === t.dataset.id; });
      if (!c) return;
      if (t.dataset.act === "edit") openContactDialog(kind, c);
      if (t.dataset.act === "del") {
        if (!window.confirm("Удалить «" + c.name + "» из списка?")) return;
        list.splice(list.indexOf(c), 1);
        if (kind === "sender" && state.senderId === c.id) state.senderId = list.length ? list[0].id : null;
        if (kind === "recipient" && state.recipientId === c.id) state.recipientId = list.length ? list[0].id : null;
        persistContacts().then(renderContacts);
        renderContacts();
      }
      return;
    }
    var add = ev.target.closest("[data-add]");
    if (add) { openContactDialog(add.dataset.add, null); return; }
    var card = ev.target.closest(".contact-card");
    if (card && card.dataset.kind) selectContact(card.dataset.kind, card.dataset.id);
  });

  // ---------- история отправок и сохранённые письма ----------

  function actionTitle(action) {
    if (action === "pdf") return "PDF";
    if (action === "saved") return "Сохранено";
    return "Печать";
  }

  function persistHistory() { return api.saveHistory(state.history); }
  function persistLetters() { return api.saveLetters(state.letters); }

  function addHistoryEntry(action) {
    var s = selectedSender();
    var r = selectedRecipient();
    if (!s || !r) return null;
    state.history = state.history.filter(function (h) {
      return !(h.sender.id === s.id && h.recipient.id === r.id);
    });
    var entry = {
      id: newId(),
      date: new Date().toISOString(),
      action: action,
      sender: Object.assign({}, s),
      recipient: Object.assign({}, r)
    };
    state.history.unshift(entry);
    if (state.history.length > 50) state.history.length = 50;
    persistHistory();
    return entry;
  }

  /** Письмо из «Отправленных» для записи истории (с трек-номером или без). */
  function findLetterForEntry(entry) {
    var pair = state.letters.filter(function (l) {
      return l.sender.id === entry.sender.id && l.recipient.id === entry.recipient.id;
    });
    return pair.find(function (l) { return !!(l.barcode && l.barcode.length); }) || pair[0] || null;
  }

  /** Сохранить письмо (наклейку) в «Отправленных»; повторное сохранение обновляет запись. */
  function saveLetter(sender, recipient, label) {
    var existing = state.letters.find(function (l) {
      return l.sender.id === sender.id && l.recipient.id === recipient.id;
    });
    var action = label && label.action ? label.action : "saved";
    var date = label && label.date ? label.date : new Date().toISOString();
    if (existing) {
      existing.sender = Object.assign({}, sender);
      existing.recipient = Object.assign({}, recipient);
      existing.labelDate = date;
      existing.labelAction = action;
      persistLetters();
      return existing;
    }
    var letter = {
      id: newId(),
      createdAt: new Date().toISOString(),
      barcode: "",
      sender: Object.assign({}, sender),
      recipient: Object.assign({}, recipient),
      labelDate: date,
      labelAction: action
    };
    state.letters.unshift(letter);
    persistLetters();
    return letter;
  }

  function historyRows() {
    var rows = [];
    // сохранённые письма без трек-номера, для которых ещё нет записи в истории
    state.letters.forEach(function (l) {
      if (l.barcode) return;
      var hasEntry = state.history.some(function (h) {
        return h.sender.id === l.sender.id && h.recipient.id === l.recipient.id;
      });
      if (!hasEntry) {
        rows.push({
          kind: "orphan",
          key: l.id,
          date: l.createdAt,
          action: l.labelAction || "saved",
          sender: l.sender,
          recipient: l.recipient,
          letter: l
        });
      }
    });
    state.history.forEach(function (h) {
      rows.push({
        kind: "entry",
        key: h.id,
        date: h.date,
        action: h.action,
        sender: h.sender,
        recipient: h.recipient,
        letter: findLetterForEntry(h)
      });
    });
    return rows;
  }

  function renderHistory() {
    var box = $("historyList");
    var rows = historyRows();
    $("historyFoot").hidden = !state.history.length;
    if (!rows.length) {
      box.innerHTML = '<div class="history-empty">Здесь появятся отправки после печати, сохранения PDF или кнопки «Сохранить в отправленных». Нажмите на запись, чтобы вернуться к ней, а трек-номер привяжите кнопкой в строке.</div>';
      return;
    }
    box.innerHTML = rows.map(function (row) {
      var isCurrent = state.senderId === row.sender.id && state.recipientId === row.recipient.id;
      var barcode = row.letter && row.letter.barcode ? row.letter.barcode : "";
      var addr = contactAddressInline(row.recipient);
      var idx = row.recipient.index ? '<span class="history-index">' + esc(row.recipient.index) + "</span>" : "";
      return '<div class="history-card' + (isCurrent ? " current" : "") + '" data-hkind="' + row.kind + '" data-hkey="' + esc(row.key) + '">' +
        '<div class="history-top">' +
          '<span class="history-action">' + esc(actionTitle(row.action)) + "</span>" +
          '<span class="history-date">' + esc(fmtDate(row.date, true)) + "</span>" +
          '<span class="history-btns">' +
            '<button class="icon-btn" data-hact="track" title="' + (barcode ? "Редактировать трек-номер" : "Привязать трек-номер") + '">🔗</button>' +
            '<button class="icon-btn danger" data-hact="del" title="Удалить запись">✕</button>' +
          "</span>" +
        "</div>" +
        '<div class="history-title">' + esc(row.recipient.name || "Получатель") + "</div>" +
        '<div class="history-sub">от ' + esc(row.sender.name || "Отправитель") + "</div>" +
        (addr ? '<div class="history-meta">' + esc(addr) + "</div>" : "") +
        '<div class="history-badges">' + idx + (barcode ? '<span class="history-track">трек ' + esc(barcode) + "</span>" : "") + "</div>" +
        "</div>";
    }).join("");
  }

  function selectOrRestore(snapshot, kind) {
    var list = kind === "sender" ? state.senders : state.recipients;
    if (list.some(function (c) { return c.id === snapshot.id; })) {
      if (kind === "sender") state.senderId = snapshot.id; else state.recipientId = snapshot.id;
      return;
    }
    var match = list.find(function (c) { return sameFields(c, snapshot); });
    if (match) {
      if (kind === "sender") state.senderId = match.id; else state.recipientId = match.id;
      return;
    }
    var restored = Object.assign({}, snapshot);
    if (!restored.id || list.some(function (c) { return c.id === restored.id; })) restored.id = newId();
    list.push(restored);
    persistContacts();
    if (kind === "sender") state.senderId = restored.id; else state.recipientId = restored.id;
  }

  function repeatHistory(row) {
    selectOrRestore(row.sender, "sender");
    selectOrRestore(row.recipient, "recipient");
    try {
      localStorage.setItem("konverty.senderId", state.senderId || "");
      localStorage.setItem("konverty.recipientId", state.recipientId || "");
    } catch (e) {}
    renderContacts();
    switchTab("label");
    toast("Отправитель и получатель выбраны — можно печатать наклейку.");
  }

  function deleteHistoryRow(row) {
    var letter = row.letter;
    var msg;
    if (letter) {
      msg = letter.barcode
        ? "Запись истории, письмо и трек-номер " + letter.barcode + " будут удалены из «Отслеживания»."
        : "Запись истории и сохранённое письмо будут удалены.";
    } else {
      msg = "Запись о прошлой отправке будет удалена. Контакты останутся на месте.";
    }
    if (!window.confirm(msg + "\n\nПродолжить?")) return;
    if (letter) {
      var pairLetters = state.letters.filter(function (l) {
        return l.sender.id === letter.sender.id && l.recipient.id === letter.recipient.id &&
          (l.id === letter.id || !l.barcode);
      });
      pairLetters.forEach(function (l) {
        if (l.barcode) removeParcelSilent(l.barcode);
      });
      var ids = pairLetters.map(function (l) { return l.id; });
      state.letters = state.letters.filter(function (l) { return ids.indexOf(l.id) < 0; });
      persistLetters();
    }
    if (row.kind === "entry") {
      state.history = state.history.filter(function (h) { return h.id !== row.key; });
      persistHistory();
    }
    reconcileSelection();
    renderHistory();
    renderTracking();
  }

  $("historyList").addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-hact]");
    var card = ev.target.closest(".history-card");
    if (!card) return;
    var rows = historyRows();
    var row = rows.find(function (r) { return r.kind === card.dataset.hkind && r.key === card.dataset.hkey; });
    if (!row) return;
    if (btn) {
      ev.stopPropagation();
      if (btn.dataset.hact === "track") {
        openTrackDialog({
          letter: row.letter || null,
          sender: row.sender,
          recipient: row.recipient,
          label: row,
          oldBarcode: row.letter && row.letter.barcode ? row.letter.barcode : ""
        });
      }
      if (btn.dataset.hact === "del") deleteHistoryRow(row);
      return;
    }
    repeatHistory(row);
  });

  $("btnClearHistory").addEventListener("click", function () {
    if (!window.confirm("Очистить историю отправок? Контакты и сохранённые письма останутся.")) return;
    state.history = [];
    persistHistory();
    renderHistory();
    renderTracking();
  });

  $("btnExport").addEventListener("click", function () {
    api.exportBackup().then(function (res) {
      if (res && res.ok) {
        toast("Экспортировано: отправителей " + res.senders + ", получателей " + res.recipients + ", история " + res.history + " → " + res.path);
      } else if (res && res.canceled) {
        /* отменили */
      } else {
        toast((res && res.error) || "Не удалось экспортировать данные.");
      }
    }).catch(function (e) { toast("Ошибка экспорта: " + (e && e.message ? e.message : e)); });
  });

  $("btnImport").addEventListener("click", function () {
    api.importBackup().then(function (res) {
      if (res && res.ok) {
        if (res.contacts) {
          state.senders = res.contacts.senders || [];
          state.recipients = res.contacts.recipients || [];
        }
        if (Array.isArray(res.history)) state.history = res.history;
        if (!state.senders.some(function (c) { return c.id === state.senderId; })) state.senderId = state.senders.length ? state.senders[0].id : null;
        if (!state.recipients.some(function (c) { return c.id === state.recipientId; })) state.recipientId = state.recipients.length ? state.recipients[0].id : null;
        renderContacts();
        window.alert(res.message || "Импорт завершён.");
      } else if (res && res.canceled) {
        /* отменили */
      } else {
        toast((res && res.error) || "Не удалось импортировать файл.");
      }
    }).catch(function (e) { toast("Ошибка импорта: " + (e && e.message ? e.message : e)); });
  });

  // ---------- предпросмотр листа ----------
  function renderPreview() {
    var s = selectedSender();
    var r = selectedRecipient();
    var hint = $("labelHint");
    var ready = !!(s && r);
    $("btnPdf").disabled = !ready;
    $("btnPrint").disabled = !ready;
    $("btnSaveSent").disabled = !ready;
    if (!ready) {
      $("sheet").innerHTML = "";
      hint.textContent = !state.senders.length || !state.recipients.length
        ? "Добавьте отправителя и получателя в списках слева — наклейка появится здесь."
        : "Выберите отправителя и получателя в списках слева.";
      return;
    }
    $("sheet").innerHTML = window.LabelLayout.buildLabelSvg(s, r);
    hint.textContent = "Печать на листе A4 в альбомной ориентации, поля 0 мм, масштаб 100 %. Проверьте на принтере, что «по размеру страницы» не включено.";
    fitPreview();
  }

  function fitPreview() {
    var wrap = $("previewWrap");
    var sheet = $("sheet");
    if (!sheet.innerHTML) return;
    var availW = wrap.clientWidth - 36;
    var availH = wrap.clientHeight - 36;
    if (availW <= 0 || availH <= 0) return;
    var naturalW = sheet.offsetWidth || 1122.52;
    var naturalH = sheet.offsetHeight || 793.7;
    var k = Math.min(availW / naturalW, availH / naturalH);
    sheet.style.transform = "scale(" + k + ")";
    var holder = $("sheetHolder");
    holder.style.width = Math.round(naturalW * k) + "px";
    holder.style.height = Math.round(naturalH * k) + "px";
  }
  window.addEventListener("resize", fitPreview);
  if (window.ResizeObserver) new ResizeObserver(fitPreview).observe($("previewWrap"));

  function labelHtml() {
    var s = selectedSender();
    var r = selectedRecipient();
    if (!s || !r) return null;
    return { html: window.LabelLayout.buildLabelHtml(s, r), name: "Наклейка — " + (r.name || "получатель").slice(0, 60) };
  }

  $("btnSaveSent").addEventListener("click", function () {
    var s = selectedSender();
    var r = selectedRecipient();
    if (!s || !r) return;
    var entry = addHistoryEntry("saved");
    saveLetter(s, r, entry);
    renderHistory();
    toast("Сохранено в отправленных");
  });

  $("btnPdf").addEventListener("click", function () {
    var l = labelHtml();
    if (!l) return;
    $("btnPdf").disabled = true;
    api.exportPdf(l).then(function (res) {
      $("btnPdf").disabled = false;
      if (res && res.ok) {
        var entry = addHistoryEntry("pdf");
        saveLetter(selectedSender(), selectedRecipient(), entry);
        renderHistory();
        toast("PDF сохранён: " + res.path);
      } else if (res && res.canceled) { /* отменили диалог */ }
      else toast((res && res.error) || "Не удалось сохранить PDF.");
    }).catch(function (e) {
      $("btnPdf").disabled = false;
      toast("Не удалось сохранить PDF: " + (e && e.message ? e.message : e));
    });
  });

  $("btnPrint").addEventListener("click", function () {
    var l = labelHtml();
    if (!l) return;
    $("btnPrint").disabled = true;
    api.printLabel(l).then(function (res) {
      $("btnPrint").disabled = false;
      if (res && res.ok) {
        var entry = addHistoryEntry("print");
        saveLetter(selectedSender(), selectedRecipient(), entry);
        renderHistory();
        toast("Наклейка отправлена на печать.");
      } else if (res && res.canceled) { /* закрыли окно печати */ }
      else toast("Печать не выполнена: " + ((res && res.error) || "неизвестная причина"));
    }).catch(function (e) {
      $("btnPrint").disabled = false;
      toast("Печать не выполнена: " + (e && e.message ? e.message : e));
    });
  });

  // ---------- отслеживание ----------
  function normalizeBarcode(raw) { return String(raw || "").toUpperCase().replace(/[^0-9A-Z]/g, ""); }
  function barcodeError(code) {
    if (!code) return "Введите трек-номер.";
    if (/^\d{14}$/.test(code)) return null;
    if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) return null;
    return "Трек-номер должен состоять из 14 цифр (внутрироссийский) или 13 символов вида RA123456789RU (международный).";
  }

  function hasToken() { return state.token.trim().length > 0; }

  function renderToken() {
    $("tokenInput").value = state.token;
    var st = $("tokenStatus");
    if (hasToken()) {
      st.className = "status-line status-ok";
      st.textContent = "Токен сохранён. При первом запросе он передаётся в Authorization: ApiKey ***";
    } else {
      st.className = "status-line";
      st.textContent = "Токен не задан — отслеживание работать не будет.";
    }
  }

  function findParcel(code) { return state.parcels.find(function (p) { return p.barcode === code; }) || null; }
  function letterByBarcode(code) { return state.letters.find(function (l) { return l.barcode === code; }) || null; }

  function persistTracking() { return api.saveTracking(state.parcels); }

  function ensureParcel(code) {
    var p = findParcel(code);
    if (p) return p;
    p = {
      barcode: code, addedAt: new Date().toISOString(),
      statusTitle: null, statusCode: null, statusDate: null, acceptedAt: null,
      sender: null, recipient: null, indexTo: null, weight: null, lastCheckedAt: null, lastError: null
    };
    state.parcels.unshift(p);
    persistTracking();
    return p;
  }

  function removeParcelSilent(code) {
    state.parcels = state.parcels.filter(function (p) { return p.barcode !== code; });
    delete state.details[code];
    persistTracking();
  }

  function reconcileSelection() {
    var items = trackingItems();
    if (!items.length) { state.selectedId = null; return; }
    if (!items.some(function (it) { return it.id === state.selectedId; })) state.selectedId = items[0].id;
  }

  /** Объединённый список: письма с трек-номерами + сторонние отправления. */
  function trackingItems() {
    var items = [];
    var letterCodes = {};
    state.letters.forEach(function (l) {
      if (!l.barcode) return;
      letterCodes[l.barcode] = true;
      var p = findParcel(l.barcode);
      items.push({
        id: "letter:" + l.id,
        kind: "letter",
        letter: l,
        barcode: l.barcode,
        parcel: p,
        lastEventDate: p ? (p.statusDate || p.acceptedAt || null) : null,
        sentDate: l.labelDate || l.createdAt
      });
    });
    state.parcels.forEach(function (p) {
      if (letterCodes[p.barcode]) return;
      items.push({
        id: "parcel:" + p.barcode,
        kind: "parcel",
        letter: null,
        barcode: p.barcode,
        parcel: p,
        lastEventDate: p.statusDate || p.acceptedAt || null,
        sentDate: p.acceptedAt || p.addedAt
      });
    });
    var mode = state.sortMode;
    var newest = mode === "lastEventNewest" || mode === "sentNewest";
    var byEvent = mode === "lastEventNewest" || mode === "lastEventOldest";
    items.sort(function (a, b) {
      var x = byEvent ? a.lastEventDate : a.sentDate;
      var y = byEvent ? b.lastEventDate : b.sentDate;
      if (!x && !y) return a.id < b.id ? -1 : 1;
      if (!x) return 1;
      if (!y) return -1;
      var tx = new Date(x).getTime(), ty = new Date(y).getTime();
      if (tx !== ty) return newest ? ty - tx : tx - ty;
      return a.id < b.id ? -1 : 1;
    });
    return items;
  }

  function renderTracking() {
    var items = trackingItems();
    var list = $("parcelList");
    $("parcelsTitle").textContent = "Отслеживаемые" + (items.length ? " · " + items.length : "");
    $("sortRow").hidden = !items.length;
    $("sortSelect").value = state.sortMode;
    $("btnRefreshAll").disabled = !items.length || !hasToken();
    if (!items.length) {
      list.innerHTML = '<div class="empty-note">Привяжите трек-номер к сохранённому письму в разделе «Наклейка» (кнопка 🔗 в «Истории отправок») или добавьте сторонний трек-номер выше.</div>';
      renderDetail();
      return;
    }
    list.innerHTML = items.map(function (it) {
      var p = it.parcel;
      var isLoading = !!state.loading[it.barcode];
      var pill;
      if (!p) pill = '<span class="pill">не отслеживается</span>';
      else if (isLoading) pill = '<span class="pill"><span class="spinner"></span></span>';
      else if (p.lastError) pill = '<span class="pill pill-err">ошибка</span>';
      else if (p.statusTitle) pill = '<span class="pill pill-ok">' + esc(p.statusCode ? p.statusCode : "на связи") + "</span>";
      else pill = '<span class="pill">нет данных</span>';
      var title, sub;
      if (it.letter) {
        title = it.letter.recipient.name || "Получатель";
        sub = "от " + (it.letter.sender.name || "отправителя");
      } else {
        title = (p && p.recipient) ? p.recipient : it.barcode;
        sub = "стороннее отправление";
      }
      var meta = [];
      if (p && p.statusTitle) meta.push(p.statusTitle);
      if (p && p.acceptedAt) meta.push("принято " + fmtDate(p.acceptedAt, true));
      if (p && p.lastError) meta.push(p.lastError);
      return '<div class="parcel-card' + (it.id === state.selectedId ? " selected" : "") + '" data-item="' + esc(it.id) + '">' +
        '<div class="parcel-top"><span class="parcel-code">' + esc(it.barcode) + "</span>" + pill + "</div>" +
        '<div class="parcel-title">' + esc(title) + "</div>" +
        '<div class="parcel-meta">' + esc(sub) + "</div>" +
        (meta.length ? '<div class="parcel-meta">' + esc(meta.join(" · ")) + "</div>" : "") +
        "</div>";
    }).join("");
    renderDetail();
  }

  function renderDetail() {
    var box = $("trackDetail");
    var items = trackingItems();
    var it = items.find(function (x) { return x.id === state.selectedId; }) || null;
    if (!it) {
      box.innerHTML = '<div class="detail-empty">Выберите отправление в списке слева или добавьте трек-номер.</div>';
      return;
    }
    var p = it.parcel;
    var d = p ? state.details[p.barcode] : null;
    var html = [];
    if (it.letter) {
      html.push('<div class="detail-letter">');
      html.push('<div class="detail-letter-title">' + esc(it.letter.recipient.name || "Получатель") + "</div>");
      html.push('<div class="detail-letter-sub">от ' + esc(it.letter.sender.name || "Отправителя") + "</div>");
      if (it.letter.recipient.city || it.letter.recipient.street) {
        html.push('<div class="detail-letter-sub">' + esc(contactAddressInline(it.letter.recipient)) + "</div>");
      }
      var lab = it.letter.labelDate
        ? "Наклейка: " + actionTitle(it.letter.labelAction) + " · " + fmtDate(it.letter.labelDate)
        : "Наклейка сохранена " + fmtDate(it.letter.createdAt);
      html.push('<div class="detail-letter-lab">' + esc(lab) + "</div>");
      html.push("</div>");
    }
    html.push('<div class="detail-code">' + esc(it.barcode) +
      (it.letter ? ' <button class="btn btn-ghost btn-small" id="btnDetailEditTrack">Редактировать трек-номер…</button>' : "") + "</div>");
    html.push('<div class="detail-current">' + (state.loading[it.barcode] ? '<span class="spinner"></span>' : "") +
      esc((p && p.statusTitle) || (p && p.lastError ? "Статус не получен" : "Данных пока нет")) +
      (p && p.statusDate ? ' <span class="group-date">' + esc(fmtDate(p.statusDate)) + "</span>" : "") + "</div>");
    if (p && p.lastError) html.push('<div class="parcel-error" style="margin-top:8px;">' + esc(p.lastError) + "</div>");

    var info = [];
    function addInfo(label, value) { if (value) info.push("<div><b>" + esc(label) + "</b>" + esc(value) + "</div>"); }
    if (d) {
      addInfo("Тип", [d.mailTypeText, d.mailRankText].filter(Boolean).join(" · "));
      addInfo("Категория", d.mailCtgText);
      addInfo("Вес", fmtWeight(d.weight));
      addInfo("Отправитель", d.sender);
      addInfo("Получатель", d.recipient);
      addInfo("Откуда", [d.indexFrom, d.originCity].filter(Boolean).join(" "));
      addInfo("Куда", [d.indexTo, d.destinationCity].filter(Boolean).join(" "));
    } else if (p && (p.acceptedAt || p.recipient)) {
      addInfo("Принято", fmtDate(p.acceptedAt));
      addInfo("Получатель", p.recipient);
      addInfo("Куда", p.indexTo || "");
    }
    if (it.letter) {
      addInfo("От кого", it.letter.sender.name);
      addInfo("Кому", it.letter.recipient.name);
      addInfo("Адрес", contactAddressInline(it.letter.recipient));
    }
    if (p) addInfo("Проверено", fmtDate(p.lastCheckedAt));
    if (info.length) html.push('<div class="detail-info">' + info.join("") + "</div>");

    if (d && d.groups.length) {
      d.groups.forEach(function (g) {
        html.push('<div class="group-card' + (g.future ? " future" : "") + '">');
        html.push('<div class="group-head"><div class="group-title">' + esc(g.title) + (g.future ? ' <span class="pill pill-warn">ожидается</span>' : "") +
          '</div><div class="group-date">' + esc(fmtDate(g.date)) + "</div></div>");
        g.events.forEach(function (e) {
          var text = [e.humanStatus || "", e.city ? "(" + e.city + ")" : "", e.description || ""].filter(Boolean).join(" ");
          html.push('<div class="event-row"><div class="event-date">' + esc(fmtDate(e.date)) + '</div><div class="event-text">' + esc(text) + "</div></div>");
        });
        html.push("</div>");
      });
    } else if (d && !state.loading[it.barcode] && !(p && p.lastError)) {
      html.push('<div class="empty-note" style="margin-top:14px;">Сервис пока не вернул ни одной операции по этому отправлению — трек-номер ещё мог не попасть в систему.</div>');
    }

    html.push('<div class="stage-actions" style="margin-top:16px;">' +
      '<button class="btn btn-ghost btn-small" id="btnDetailRefresh">Обновить</button>' +
      (it.letter
        ? '<button class="btn btn-danger btn-small" id="btnDetailDelete">Отвязать из отслеживания</button>'
        : '<button class="btn btn-danger btn-small" id="btnDetailDelete">Удалить из отслеживания</button>') + "</div>");
    box.innerHTML = html.join("");

    var r = $("btnDetailRefresh");
    if (r) r.addEventListener("click", function () { refreshParcel(it.barcode); });
    var edit = $("btnDetailEditTrack");
    if (edit) edit.addEventListener("click", function () {
      openTrackDialog({ letter: it.letter, oldBarcode: it.barcode });
    });
    var del = $("btnDetailDelete");
    if (del) del.addEventListener("click", function () {
      if (it.letter) {
        if (!window.confirm("Отвязать трек-номер " + it.barcode + "? Письмо останется в «Истории отправок» без трек-номера.")) return;
        it.letter.barcode = "";
        persistLetters();
        removeParcelSilent(it.barcode);
      } else {
        if (!window.confirm("Удалить " + it.barcode + " из отслеживания?")) return;
        removeParcelSilent(it.barcode);
      }
      reconcileSelection();
      renderTracking();
      renderHistory();
    });
  }

  function isStale(p) {
    if (!p.lastCheckedAt) return true;
    return (Date.now() - new Date(p.lastCheckedAt).getTime()) > 10 * 60 * 1000;
  }

  function refreshParcel(barcode) {
    if (state.loading[barcode]) return Promise.resolve(false);
    if (!findParcel(barcode)) return Promise.resolve(false);
    if (!hasToken()) {
      var pp = findParcel(barcode);
      pp.lastError = "Не задан токен API. Вставьте его в поле «Токен API» в разделе «Отслеживание».";
      persistTracking();
      renderTracking();
      return Promise.resolve(false);
    }
    state.loading[barcode] = true;
    renderTracking();
    return api.fetchTracking(barcode).then(function (res) {
      delete state.loading[barcode];
      var p = findParcel(barcode);
      if (!p) { renderTracking(); return false; }
      p.lastCheckedAt = (res && res.checkedAt) || new Date().toISOString();
      if (res && res.ok) {
        state.details[barcode] = res.detail;
        var s = res.summary || {};
        p.lastError = null;
        if (s.statusTitle) { p.statusTitle = s.statusTitle; p.statusCode = s.statusCode || null; p.statusDate = s.statusDate || null; }
        if (s.acceptedAt) p.acceptedAt = s.acceptedAt;
        if (s.sender) p.sender = s.sender;
        if (s.recipient) p.recipient = s.recipient;
        if (s.indexTo) p.indexTo = s.indexTo;
        if (s.weight !== null && s.weight !== undefined) p.weight = s.weight;
      } else {
        p.lastError = (res && res.error) || "Не удалось получить статус.";
      }
      persistTracking();
      renderTracking();
      return !!(res && res.ok);
    }).catch(function (e) {
      delete state.loading[barcode];
      var p = findParcel(barcode);
      if (p) { p.lastError = "Сбой запроса: " + (e && e.message ? e.message : e); persistTracking(); }
      renderTracking();
      return false;
    });
  }

  function refreshAll() {
    if (!hasToken()) { toast("Сначала укажите токен API."); return Promise.resolve(); }
    var chain = Promise.resolve();
    state.parcels.slice().forEach(function (p) {
      chain = chain.then(function () { return refreshParcel(p.barcode); });
    });
    return chain;
  }

  function removeParcel(barcode) {
    var p = findParcel(barcode);
    if (!p) return;
    if (!window.confirm("Удалить " + barcode + " из отслеживания?")) return;
    var letter = letterByBarcode(barcode);
    if (letter) { letter.barcode = ""; persistLetters(); }
    removeParcelSilent(barcode);
    reconcileSelection();
    renderTracking();
    renderHistory();
  }

  function addParcel() {
    var code = normalizeBarcode($("barcodeInput").value);
    var err = barcodeError(code);
    if (err) { $("addError").className = "status-line status-err"; $("addError").textContent = err; return; }
    $("addError").textContent = "";
    $("barcodeInput").value = "";
    var existing = findParcel(code);
    var letter = letterByBarcode(code);
    if (existing || letter) {
      state.selectedId = letter ? "letter:" + letter.id : "parcel:" + code;
      renderTracking();
      if (existing) refreshParcel(code);
      return;
    }
    ensureParcel(code);
    state.selectedId = "parcel:" + code;
    renderTracking();
    refreshParcel(code);
  }

  // ---------- диалог трек-номера ----------
  var trackCtx = null;

  function openTrackDialog(ctx) {
    trackCtx = ctx || {};
    var old = trackCtx.oldBarcode || "";
    var letter = trackCtx.letter || null;
    var sender = letter ? letter.sender : trackCtx.sender;
    var recipient = letter ? letter.recipient : trackCtx.recipient;
    var isEdit = !!old;
    $("trackTitle").textContent = isEdit ? "Редактировать трек-номер" : "Привязать трек-номер";
    $("trackSubmit").textContent = isEdit ? "Сохранить" : "Привязать";
    var info = [];
    if (recipient) info.push("Кому: " + esc(recipient.name || "—"));
    if (sender) info.push("От кого: " + esc(sender.name || "—"));
    if (recipient && contactAddressInline(recipient)) info.push("Куда: " + esc(contactAddressInline(recipient)));
    $("trackInfo").innerHTML = info.join("<br>");
    $("trackBarcode").value = old;
    $("trackHint").textContent = "Трек-номер (РПО) — 14 цифр внутрироссийского отправления или 13 символов вида RA123456789RU; его можно взять с квитанции.";
    $("trackError").textContent = "";
    $("trackDialog").showModal();
    $("trackBarcode").focus();
    $("trackBarcode").select();
  }

  function replaceParcelBarcode(oldCode, newCode) {
    var p = findParcel(oldCode);
    if (!p) { ensureParcel(newCode); return; }
    p.barcode = newCode;
    if (state.details[oldCode]) { state.details[newCode] = state.details[oldCode]; delete state.details[oldCode]; }
    persistTracking();
  }

  $("trackForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var ctx = trackCtx;
    if (!ctx) return;
    var code = normalizeBarcode($("trackBarcode").value);
    var err = barcodeError(code);
    if (err) { $("trackError").textContent = err; return; }
    var old = ctx.oldBarcode || "";
    $("trackError").textContent = "";

    // трек-номер уже привязан к другому письму?
    var otherLetter = letterByBarcode(code);
    if (otherLetter && (!ctx.letter || otherLetter.id !== ctx.letter.id)) {
      $("trackError").textContent = "Этот трек-номер уже привязан к письму «" + (otherLetter.recipient.name || "получатель") + "».";
      return;
    }

    if (ctx.letter) {
      var letter = ctx.letter;
      if (old && old !== code) replaceParcelBarcode(old, code);
      else ensureParcel(code);
      letter.barcode = code;
      letter.labelDate = letter.labelDate || new Date().toISOString();
      letter.labelAction = letter.labelAction || "saved";
      persistLetters();
      state.selectedId = "letter:" + letter.id;
      $("trackDialog").close();
      switchTab("track");
      renderHistory();
      renderTracking();
      refreshParcel(code);
      toast(old ? "Трек-номер изменён." : "Трек-номер привязан к письму.");
      return;
    }

    // привязка к записи истории, для которой письма ещё нет
    if (ctx.sender && ctx.recipient) {
      var entry = ctx.label || null;
      var created = saveLetter(ctx.sender, ctx.recipient, entry);
      if (old && old !== code) replaceParcelBarcode(old, code);
      else ensureParcel(code);
      created.barcode = code;
      persistLetters();
      state.selectedId = "letter:" + created.id;
      $("trackDialog").close();
      switchTab("track");
      renderHistory();
      renderTracking();
      refreshParcel(code);
      toast("Трек-номер привязан к письму.");
    }
  });

  $("trackCancel").addEventListener("click", function () { $("trackDialog").close(); });
  $("trackDialog").addEventListener("click", function (ev) {
    if (ev.target === $("trackDialog")) $("trackDialog").close();
  });

  $("btnAddParcel").addEventListener("click", addParcel);
  $("barcodeInput").addEventListener("keydown", function (ev) { if (ev.key === "Enter") addParcel(); });
  $("btnRefreshAll").addEventListener("click", function () { refreshAll(); });
  $("btnOpenData").addEventListener("click", function () { api.openDataDir(); });
  $("sortSelect").addEventListener("change", function () {
    state.sortMode = $("sortSelect").value;
    try { localStorage.setItem("konverty.sortMode", state.sortMode); } catch (e) {}
    renderTracking();
  });

  $("parcelList").addEventListener("click", function (ev) {
    var card = ev.target.closest(".parcel-card");
    if (!card) return;
    var id = card.dataset.item;
    state.selectedId = id;
    renderTracking();
    var items = trackingItems();
    var it = items.find(function (x) { return x.id === id; });
    if (it && it.parcel && !state.details[it.barcode] && !state.loading[it.barcode] &&
        (!it.parcel.lastCheckedAt || isStale(it.parcel) || !it.parcel.lastError)) {
      refreshParcel(it.barcode);
    }
  });

  $("btnSaveToken").addEventListener("click", function () {
    state.token = $("tokenInput").value.trim();
    api.saveSettings({ token: state.token }).then(function () {
      renderToken();
      toast(state.token ? "Токен сохранён на этом компьютере." : "Токен очищен.");
      renderTracking();
    });
  });
  $("btnClearToken").addEventListener("click", function () {
    state.token = "";
    api.saveSettings({ token: "" }).then(function () {
      renderToken();
      toast("Токен удалён.");
      renderTracking();
    });
  });
  $("btnTokenToggle").addEventListener("click", function () {
    var inp = $("tokenInput");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  // ---------- запуск ----------
  function boot() {
    api.info().then(function (info) {
      $("versionBadge").textContent = "версия " + info.version;
    }).catch(function () {});

    try { state.sortMode = localStorage.getItem("konverty.sortMode") || "lastEventNewest"; } catch (e) {}
    if (["lastEventNewest", "lastEventOldest", "sentNewest", "sentOldest"].indexOf(state.sortMode) < 0) {
      state.sortMode = "lastEventNewest";
    }

    Promise.all([api.loadContacts(), api.loadSettings(), api.loadTracking(), api.loadHistory(), api.loadLetters()]).then(function (r) {
      var store = r[0] || { senders: [], recipients: [] };
      state.senders = store.senders || [];
      state.recipients = store.recipients || [];
      state.token = (r[1] && r[1].token) || "";
      state.parcels = (r[2] && r[2].parcels) || [];
      state.history = (r[3] && r[3].entries) || [];
      state.letters = (r[4] && r[4].letters) || [];

      // письма с трек-номерами должны иметь запись в отслеживании
      state.letters.forEach(function (l) {
        if (l.barcode && !findParcel(l.barcode)) ensureParcel(l.barcode);
      });

      var savedSender = null, savedRecipient = null;
      try {
        savedSender = localStorage.getItem("konverty.senderId");
        savedRecipient = localStorage.getItem("konverty.recipientId");
      } catch (e) {}
      state.senderId = state.senders.some(function (c) { return c.id === savedSender; }) ? savedSender : (state.senders[0] ? state.senders[0].id : null);
      state.recipientId = state.recipients.some(function (c) { return c.id === savedRecipient; }) ? savedRecipient : (state.recipients[0] ? state.recipients[0].id : null);

      var items = trackingItems();
      state.selectedId = items.length ? items[0].id : null;

      renderToken();
      renderContacts();
      renderTracking();
      switchTab("label");

      if (hasToken() && state.parcels.length) {
        var targets = state.parcels.filter(function (p) {
          return !p.acceptedAt || isStale(p) || (("parcel:" + p.barcode === state.selectedId) && !state.details[p.barcode]);
        });
        var chain = Promise.resolve();
        targets.forEach(function (p) { chain = chain.then(function () { return refreshParcel(p.barcode); }); });
      }
    }).catch(function (e) {
      toast("Ошибка чтения данных: " + (e && e.message ? e.message : e));
    });

    $("tabBtn-label").addEventListener("click", function () { switchTab("label"); });
    $("tabBtn-track").addEventListener("click", function () { switchTab("track"); });
  }

  boot();
})();
