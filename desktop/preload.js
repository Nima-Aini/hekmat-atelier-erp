const { contextBridge, ipcRenderer } = require("electron");
const api = {};
for (const name of [
  "state",
  "choose",
  "import",
  "select",
  "unlock",
  "prefs",
  "erase",
  "openOfficial",
  "pdf",
  "savePdf",
  "print",
]) {
  api[name] = async (...args) => {
    const reply = await ipcRenderer.invoke("hekmat:" + name, ...args);
    if (reply.error) throw new Error(reply.error);
    return reply.value;
  };
}
api.lock = () => ipcRenderer.send("lock");
contextBridge.exposeInMainWorld("viewer", api);
let last = 0;
for (const event of ["pointermove", "pointerdown", "wheel", "keydown"]) {
  window.addEventListener(
    event,
    (e) => {
      if (e.isTrusted && Date.now() - last > 1000) {
        last = Date.now();
        ipcRenderer.send("activity");
      }
    },
    { passive: true },
  );
}
