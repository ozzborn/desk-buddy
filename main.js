const { app, BrowserWindow } = require("electron");
const path = require("path");

process.env.PORT = process.env.PORT || "3000";
require(path.join(__dirname, "server.js"));

function createWindow() {
  const win = new BrowserWindow({
    width: 1060,
    height: 740,
    title: "Desk BUDDy — Local AI Companion",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  win.loadURL(`http://127.0.0.1:${process.env.PORT}`);
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
