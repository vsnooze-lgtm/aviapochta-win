/* Локальный смоук-тест интерфейса (npx electron dev/smoke-main.js):
 * открывает ui/index.html с заглушкой preload, снимает скриншоты обеих вкладок
 * и сохраняет PDF наклейки в dev/out — без Windows и без настоящего API. */
"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");

const OUT = path.join(__dirname, "out");

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function printHtmlToPdf(html, outFile) {
  const tmp = path.join(OUT, "label.html");
  fs.writeFileSync(tmp, html, "utf8");
  const win = new BrowserWindow({ show: false, width: 1200, height: 900 });
  await win.loadFile(tmp);
  await sleep(250);
  const pdf = await win.webContents.printToPDF({
    landscape: true, pageSize: "A4", printBackground: true, preferCSSPageSize: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0, marginType: "none" }
  });
  fs.writeFileSync(outFile, pdf);
  win.destroy();
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  ipcMain.handle("smoke:pdf", async (_e, payload) => {
    await printHtmlToPdf(payload.html, path.join(OUT, "label-from-ui.pdf"));
    return { ok: true, path: path.join(OUT, "label-from-ui.pdf") };
  });

  const win = new BrowserWindow({
    width: 1320, height: 880, show: false,
    webPreferences: {
      preload: path.join(__dirname, "mock-preload.js"),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  win.webContents.on("console-message", (_e, level, message) => {
    fs.appendFileSync(path.join(OUT, "console.log"), "[" + level + "] " + message + "\n");
  });
  await win.loadFile(path.join(__dirname, "..", "ui", "index.html"));
  await sleep(1200);

  let img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, "ui-label.png"), img.toPNG());

  // PDF через настоящий buildLabelHtml из окна
  const html = await win.webContents.executeJavaScript(
    "window.LabelLayout.buildLabelHtml(window.LabelLayout.__testSender || {name:'ООО «Пример»',index:'101000',city:'г. Москва',street:'ул. Примерная, д. 1',unit:''},{name:'Бюро «Образец»',index:'190000',city:'г. Санкт-Петербург',street:'ул. Тестовая, д. 2',unit:'кв. 3'})"
  );
  await printHtmlToPdf(html, path.join(OUT, "label.pdf"));

  // клик по «Скачать PDF» — проверяем связку кнопка → IPC → PDF
  await win.webContents.executeJavaScript("document.getElementById('btnPdf').click()");
  await sleep(900);

  // «Сохранить в отправленных» — запись в истории не должна дублироваться
  await win.webContents.executeJavaScript("document.getElementById('btnSaveSent').click()");
  await sleep(400);
  const hist = await win.webContents.executeJavaScript("document.querySelectorAll('#historyList .history-card').length");
  console.log("SMOKE_HISTORY_ROWS=" + hist);
  img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, "ui-label.png"), img.toPNG());

  // вкладка «Отслеживание»
  await win.webContents.executeJavaScript("document.getElementById('tabBtn-track').click()");
  await sleep(900);
  img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, "ui-track.png"), img.toPNG());

  console.log("SMOKE_DONE");
  app.quit();
});
