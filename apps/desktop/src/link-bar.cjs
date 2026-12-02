// The link viewer's bar (link-bar.html; openLink in main.js): shows the page's
// title and host, and sends its buttons to the main process. Sandboxed, so
// CommonJS and a single file. Nothing is exposed to the bar's page.
const { ipcRenderer } = require("electron");

let loading = false;
window.addEventListener("DOMContentLoaded", () => {
  const theme = new URLSearchParams(location.search).get("theme");
  if (["light", "dark", "black"].includes(theme))
    document.documentElement.dataset.theme = theme;
  for (const id of ["close", "back", "forward", "external"])
    document
      .getElementById(id)
      .addEventListener("click", () => ipcRenderer.send("openrelay:link-bar", id));
  document
    .getElementById("reload")
    .addEventListener("click", () =>
      ipcRenderer.send("openrelay:link-bar", loading ? "stop" : "reload"),
    );
});

ipcRenderer.on("openrelay:link-state", (_event, state) => {
  if (!document.body) return; // The bar sends it again once loaded.
  let host = "";
  try {
    host = new URL(state.url).host;
  } catch {
    // Not loaded yet.
  }
  loading = Boolean(state.loading);
  document.body.classList.toggle("loading", loading);
  document.getElementById("title").textContent = state.title || host;
  document.getElementById("host").textContent = host;
  document.getElementById("forward").disabled = !state.canGoForward;
  document.title = state.title || host || "Link";
});
