// Full-page screenshots with exact viewport emulation via the Chrome DevTools Protocol.
// Usage: node tools/shot.mjs <url> <out.png> <width> [url out width ...]
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9333;
const jobs = [];
const a = process.argv.slice(2);
for (let i = 0; i < a.length; i += 3) jobs.push({ url: a[i], out: a[i + 1], width: Number(a[i + 2]) });

const profile = mkdtempSync(join(tmpdir(), "shot-"));
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find(t => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

try {
  const ws = new WebSocket(await target());
  await new Promise(r => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map(); const waiters = [];
  ws.addEventListener("message", e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method) waiters.filter(w => w.method === m.method).forEach(w => w.resolve(m));
  });
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const once = method => new Promise(resolve => waiters.push({ method, resolve }));
  await send("Page.enable");
  for (const j of jobs) {
    await send("Emulation.setDeviceMetricsOverride", { width: j.width, height: 900, deviceScaleFactor: 1, mobile: j.width < 768 });
    const loaded = once("Page.loadEventFired");
    await send("Page.navigate", { url: j.url });
    await loaded; await sleep(1500);
    const { result } = await send("Runtime.evaluate", { expression: "JSON.stringify([document.documentElement.scrollWidth, document.documentElement.scrollHeight])", returnByValue: true });
    const [sw, sh] = JSON.parse(result.result.value);
    await send("Emulation.setDeviceMetricsOverride", { width: j.width, height: sh, deviceScaleFactor: 1, mobile: j.width < 768 });
    await sleep(300);
    const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: j.width, height: sh, scale: 1 } });
    writeFileSync(j.out, Buffer.from(shot.result.data, "base64"));
    const extra = await send("Runtime.evaluate", { expression: "window.__result || ''", returnByValue: true });
    console.log(`${j.out}: ${j.width}x${sh} (scrollWidth ${sw}${sw > j.width ? " — HORIZONTAL OVERFLOW" : ""}) ${extra.result.result.value}`);
  }
  ws.close();
} finally {
  chrome.kill();
}
