// SOS box – webový dashboard (GitHub Pages)
// Připojuje se přes MQTT over WebSocket na veřejný broker a čte topicy
// "sosbox/<DEVICE_ID>/#", které publikuje ESP32.

const BROKER_URL = "wss://broker.hivemq.com:8884/mqtt";
// ID krabičky – musí odpovídat DEVICE_ID v include/secrets.h
const DEVICE_ID = "sosbox-2005b136";

const LABELS = {
  lid_open:   "Krabička OTEVŘENA",
  lid_closed: "Krabička zavřena",
  red:        "Stisknuto ČERVENÉ tlačítko",
  green:      "Stisknuto ZELENÉ tlačítko",
  boot:       "Krabička se zapnula",
  reset:      "Data vymazána",
};

const $ = (id) => document.getElementById(id);
let client = null;
let events = [];            // [{type, ts, uptime}]
let lidState = null;
let buttonStateFromDevice = false;  // novější firmware posílá stav tlačítek
const releaseTimers = {};

function init() {
  $("pingBtn").addEventListener("click", () => client?.publish(topic("cmd"), "ping"));
  $("notifyBtn").addEventListener("click", enableNotifications);
  $("resetBtn").addEventListener("click", resetData);
  initTheme();
  updateNotifyBtn();
  renderLog();
  connect();
}

const topic = (sub) => `sosbox/${DEVICE_ID}/${sub}`;

// ---------------------------------------------------------------------------
// Světlý / tmavý režim – volba se pamatuje, jinak se řídí systémem
// ---------------------------------------------------------------------------
const THEME_KEY = "sosbox.theme";

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const light = theme === "light";
  $("themeBtn").setAttribute("aria-label", light ? "Přepnout na tmavý režim" : "Přepnout na světlý režim");
  $("themeBtn").title = light ? "Tmavý režim" : "Světlý režim";
  document.querySelector('meta[name="theme-color"]').content = light ? "#FFFFFF" : "#0F172A";
}

function initTheme() {
  applyTheme(document.documentElement.dataset.theme || "dark");
  $("themeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", (e) => {
    if (!localStorage.getItem(THEME_KEY)) applyTheme(e.matches ? "light" : "dark");
  });
}

// Smaže historii: krabička vyprázdní svou paměť a pošle novou (prázdnou)
// historii; navíc rovnou přepíšeme uloženou historii na brokeru.
function resetData() {
  if (!client?.connected) {
    alert("Nejsem připojený k brokeru, reset teď nejde.");
    return;
  }
  if (!confirm("Opravdu smazat všechny události a počty stisků?")) return;
  client.publish(topic("history"), "[]", { retain: true });
  client.publish(topic("cmd"), "reset");
  events = [];
  renderLog();
}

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
  for (const color of ["red", "green"]) {
    if (s[color]) {
      buttonStateFromDevice = true;
      setButton(color, s[color]);
    } else if (!buttonStateFromDevice) {
      setButton(color, "released");
    }
  }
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
  document.title = state === "open" ? "(!) OTEVŘENO – SOS box" : "SOS box";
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
    const last = events.filter((e) => e.type === color).at(-1);
    $(color + "Last").textContent = last
      ? "naposledy " + (last.ts ? formatTime(last.ts) : "—")
      : "zatím nestisknuto";
  }
  if (lidState) setLid(lidState);
}

// Stav tlačítka: "pressed" = zmáčknuto (zvýrazněno jako otevřené víko)
function setButton(color, state) {
  const card = $(color + "Card");
  const pressed = state === "pressed";
  card.classList.toggle("pressed", pressed);
  card.classList.toggle("released", !pressed);
  $(color + "Value").textContent = pressed ? "ZMÁČKNUTO" : "Nezmáčknuto";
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
  if (e.type === "red" || e.type === "green") {
    flash(e.type + "Card");
    // starší firmware neposílá stav tlačítek – ukážeme stisk aspoň na chvíli
    if (!buttonStateFromDevice) {
      setButton(e.type, "pressed");
      clearTimeout(releaseTimers[e.type]);
      releaseTimers[e.type] = setTimeout(() => setButton(e.type, "released"), 2000);
    }
  }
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
    btn.querySelector("span").textContent = "Upozornění zapnuta";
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
