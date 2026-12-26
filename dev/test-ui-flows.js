process.on("unhandledRejection", e=>{console.error(e);process.exit(1)});
/* Сценарный тест интерфейса (npx electron dev/test-ui-flows.js):
 * диалог контакта (индекс → город), привязка трек-номера из истории, сортировка. */
"use strict";

const { app, BrowserWindow } = require("electron");
const path = require("path");

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1320, height: 880, show: false,
    webPreferences: {
      preload: path.join(__dirname, "mock-preload.js"),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  await win.loadFile(path.join(__dirname, "..", "ui", "index.html"));
  const js = code => win.webContents.executeJavaScript(code);
  await sleep(800);
  if (!(await js(`document.title === 'Авиапочта' && !!document.querySelector('.stamp')`))) throw Error("Missing Airmail UI");
  const capture = async name => {
    await sleep(250);
    require("fs").mkdirSync("dev/out", {recursive:true});
    require("fs").writeFileSync(`dev/out/${name}.png`, (await win.capturePage()).toPNG());
    const clipped = await js(`Array.from(document.querySelectorAll("button")).filter(b=>b.offsetWidth && b.scrollWidth>b.clientWidth+1).map(b=>b.id)`);
    if (clipped.length) throw Error(`Button overflow: ${clipped}`);
  };
  await capture("label");
  await js(`document.getElementById("tabBtn-track").click()`);
  await capture("tracking");
  await js(`document.getElementById("tabBtn-label").click()`);


  const results = [];
  function check(name, cond) { results.push((cond ? "OK " : "FAIL ") + name); }

  // 1. Диалог контакта: ввод индекса подставляет город
  await js("document.querySelector('[data-add=\"recipient\"]').click()");
  await sleep(150);
  await js("(() => { const el = document.getElementById('contactIndex'); el.value = '190000'; el.dispatchEvent(new Event('input')); })()");
  await sleep(900);
  const city = await js("document.getElementById('contactCity').value");
  const hint = await js("document.getElementById('cityHint').textContent");
  check("lookup city 190000 → " + city + " (" + hint + ")", city === "г. Санкт-Петербург");
  await js("document.getElementById('contactCancel').click()");

  // 2. Привязка трек-номера к записи истории без письма
  await js("document.querySelector('.history-card [data-hact=\"track\"]').click()");
  await sleep(200);
  check("track dialog opened", await js("document.getElementById('trackDialog').open === true"));
  await js("document.getElementById('trackBarcode').value = '00000000000000'");
  await js("document.getElementById('trackForm').requestSubmit()");
  await sleep(500);
  const rows = await js("document.querySelectorAll('#historyList .history-card').length");
  const trackBadge = await js("(document.querySelector('#historyList .history-track') || {}).textContent || ''");
  const trackCount = await js("document.querySelectorAll('#parcelList .parcel-card').length");
  check("history rows = " + rows + ", badge = " + trackBadge + ", tracking items = " + trackCount,
    rows === 1 && trackBadge.indexOf("00000000000000") >= 0 && trackCount === 1);

  // 3. Ошибка неверного трек-номера
  await js("document.querySelector('.history-card [data-hact=\"track\"]').click()");
  await sleep(150);
  await js("document.getElementById('trackBarcode').value = '123'");
  await js("document.getElementById('trackForm').requestSubmit()");
  await sleep(150);
  const err = await js("document.getElementById('trackError').textContent");
  check("invalid barcode error", err.length > 0);
  await js("document.getElementById('trackCancel').click()");

  // 4. Сортировка сохраняется
  await js("(() => { const s = document.getElementById('sortSelect'); s.value = 'sentOldest'; s.dispatchEvent(new Event('change')); })()");
  const stored = await js("localStorage.getItem('konverty.sortMode')");
  check("sort persisted", stored === "sentOldest");

  console.log("FLOW_TEST_RESULTS");
  console.log(results.join("\n"));
  const failed = results.filter(r => r.indexOf("FAIL") === 0).length;
  console.log("FLOW_TESTS " + (failed ? "FAILED: " + failed : "OK"));
  app.exit(failed ? 1 : 0);
});
