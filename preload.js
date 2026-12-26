/* Мост между окном приложения и главным процессом (Electron contextBridge). */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("konverty", {
  info: () => ipcRenderer.invoke("app:info"),
  openDataDir: () => ipcRenderer.invoke("app:openDataDir"),

  loadContacts: () => ipcRenderer.invoke("contacts:load"),
  saveContacts: contacts => ipcRenderer.invoke("contacts:save", contacts),

  loadHistory: () => ipcRenderer.invoke("history:load"),
  saveHistory: entries => ipcRenderer.invoke("history:save", entries),

  loadLetters: () => ipcRenderer.invoke("letters:load"),
  saveLetters: letters => ipcRenderer.invoke("letters:save", letters),

  loadSettings: () => ipcRenderer.invoke("settings:load"),
  saveSettings: settings => ipcRenderer.invoke("settings:save", settings),

  lookupCity: index => ipcRenderer.invoke("city:lookup", index),

  exportBackup: () => ipcRenderer.invoke("backup:export"),
  importBackup: () => ipcRenderer.invoke("backup:import"),

  loadTracking: () => ipcRenderer.invoke("tracking:load"),
  saveTracking: parcels => ipcRenderer.invoke("tracking:save", parcels),
  fetchTracking: barcode => ipcRenderer.invoke("tracking:fetch", barcode),

  exportPdf: payload => ipcRenderer.invoke("label:pdf", payload),
  printLabel: payload => ipcRenderer.invoke("label:print", payload)
});
