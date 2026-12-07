// SOS box – webový dashboard (GitHub Pages)
// Připojuje se přes MQTT over WebSocket na veřejný broker a čte topicy
// "sosbox/<DEVICE_ID>/#", které publikuje ESP32.

const BROKER_URL = "wss://broker.hivemq.com:8884/mqtt";
const STORAGE_KEY = "sosbox.deviceId";

const LABELS = {
  lid_open:   "Krabička OTEVŘENA",
  lid_closed: "Krabička zavřena",
  red:        "Stisknuto ČERVENÉ tlačítko",
  green:      "Stisknuto ZELENÉ tlačítko",
  boot:       "Krabička se zapnula",
};

const $ = (id) => document.getElementById(id);
let client = null;
let deviceId = null;
let events = [];            // [{type, ts, uptime}]
let lidState = null;

// ---------------------------------------------------------------------------
// Device ID: ?id=... v URL > localStorage > formulář
// ---------------------------------------------------------------------------
function init() {
  const fromUrl = new URLSearchParams(location.search).get("id");
  if (fromUrl) localStorage.setItem(STORAGE_KEY, fromUrl.trim());
  deviceId = localStorage.getItem(STORAGE_KEY);

  $("setupForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("deviceIdInput").value.trim();
    if (!v) return;
    localStorage.setItem(STORAGE_KEY, v);
    location.search = "";
    location.reload();
  });
  $("changeIdBtn").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    location.href = location.pathname;
  });
  $("pingBtn").addEventListener("click", () => client?.publish(topic("cmd"), "ping"));
  $("notifyBtn").addEventListener("click", enableNotifications);
  updateNotifyBtn();

  if (!deviceId) {
    $("setup").hidden = false;
    return;
  }
  $("dashboard").hidden = false;
  $("logSection").hidden = false;
  renderLog();
  connect();
}

const topic = (sub) => `sosbox/${deviceId}/${sub}`;

// ---------------------------------------------------------------------------
// MQTT
// ---------------------------------------------------------------------------
function connect() {
  setPill("brokerPill", "Broker: připojuji…", "wait");
  client = mqtt.connect(BROKER_URL, {
    clientId: "sosbox-web-" + Math.random().toString(16).slice(2, 10),
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  });

  client.on("connect", () => {
    setPill("brokerPill", "Broker: připojeno", "ok");
    client.subscribe(topic("#"));
  });
  client.on("reconnect", () => setPill("brokerPill", "Broker: znovu připojuji…", "wait"));
  client.on("offline",   () => setPill("brokerPill", "Broker: offline", "bad"));
  client.on("error",     (err) => console.error("MQTT", err));

  client.on("message", (t, payload) => {
    const sub = t.slice(topic("").length);
    const text = payload.toString();
    try {
      switch (sub) {
        case "status":  onStatus(text); break;
        case "state":   onState(JSON.parse(text)); break;
        case "event":   onEvent(JSON.parse(text)); break;
        case "history": onHistory(JSON.parse(text)); break;
      }
    } catch (e) {
      console.warn("Neplatná zpráva", t, text, e);
    }
  });
}

function onStatus(text) {
  if (text === "online") setPill("devicePill", "Krabička: online", "ok");
  else setPill("devicePill", "Krabička: offline", "bad");
}

function onState(s) {
  setLid(s.lid);
  const parts = [];
  if (s.ip) parts.push(`IP ${s.ip}`);
  if (s.rssi) parts.push(`WiFi ${s.rssi} dBm`);
  if (s.uptime) parts.push(`běží ${formatDuration(s.uptime)}`);
  if (s.ts) parts.push(`aktualizováno ${formatTime(s.ts)}`);
  $("deviceMeta").textContent = parts.join(" · ");
}

function onHistory(list) {
  if (!Array.isArray(list)) return;
  events = list.slice();
  renderLog();
}

function onEvent(e) {
  if (events.some((x) => sameEvent(x, e))) return;
  events.push(e);
  if (events.length > 200) events.shift();
  renderLog();
  alertFor(e);
}

const sameEvent = (a, b) => a.type === b.type && a.uptime === b.uptime;

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------
function setPill(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = "pill " + (cls || "");
}

function setLid(state) {
  lidState = state;
  const card = $("lidCard");
  card.classList.remove("open", "closed");
  if (state === "open")   { card.classList.add("open");   $("lidValue").textContent = "OTEVŘENO"; }
  if (state === "closed") { card.classList.add("closed"); $("lidValue").textContent = "Zavřeno"; }
  const last = [...events].reverse().find((e) => e.type === "lid_open" || e.type === "lid_closed");
  $("lidSince").textContent = last?.ts ? `od ${formatTime(last.ts)}` : "";
  document.title = state === "open" ? "🚨 OTEVŘENO – SOS box" : "SOS box";
}

function renderLog() {
  const ul = $("log");
  ul.innerHTML = "";
  const list = [...events].reverse();
  if (!list.length) {
    ul.innerHTML = '<li><span class="empty">Zatím žádné události.</span></li>';
  }
  for (const e of list) {
    const li = document.createElement("li");
    li.className = "t-" + e.type;
    li.innerHTML = `<span class="dot"></span><span></span><time></time>`;
    li.children[1].textContent = LABELS[e.type] || e.type;
    li.children[2].textContent = e.ts ? formatTime(e.ts) : "čas neznámý";
    ul.appendChild(li);
  }

  for (const color of ["red", "green"]) {
    const presses = events.filter((e) => e.type === color);
    $(color + "Count").textContent = presses.length + "×";
    const last = presses.at(-1);
    $(color + "Last").textContent = last
      ? "naposledy " + (last.ts ? formatTime(last.ts) : "—")
      : "zatím nestisknuto";
  }
  if (lidState) setLid(lidState);
}

function flash(id) {
  const el = $(id);
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
}

// ---------------------------------------------------------------------------
// Upozornění a zvuk
// ---------------------------------------------------------------------------
function alertFor(e) {
  if (e.type === "lid_open") flash("lidCard");
  if (e.type === "red") flash("redCount");
  if (e.type === "green") flash("greenCount");
  if (!["lid_open", "red", "green"].includes(e.type)) return;

  beep(e.type === "green" ? 880 : 520, e.type === "lid_open" ? 3 : 1);
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("SOS box", { body: LABELS[e.type], tag: "sosbox-" + e.type });
  }
}

let audioCtx = null;
function beep(freq, times) {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = freq;
      o.connect(g); g.connect(audioCtx.destination);
      const t = audioCtx.currentTime + i * 0.35;
      g.gain.setValueAtTime(0.2, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      o.start(t); o.stop(t + 0.3);
    }
  } catch { /* prohlížeč zvuk nepovolil */ }
}

async function enableNotifications() {
  // kliknutí zároveň "odemkne" zvuk v prohlížeči
  audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
  audioCtx.resume();
  if ("Notification" in window) await Notification.requestPermission();
  updateNotifyBtn();
}

function updateNotifyBtn() {
  const btn = $("notifyBtn");
  if (!("Notification" in window)) { btn.hidden = true; return; }
  if (Notification.permission === "granted") {
    btn.textContent = "Upozornění zapnuta";
    btn.disabled = true;
  }
}

// ---------------------------------------------------------------------------
function formatTime(ts) {
  return new Date(ts * 1000).toLocaleString("cs-CZ", {
    day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}
function formatDuration(ms) {
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

init();
