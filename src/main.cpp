// SOS box – ESP32 firmware
//
// Hlídá otevření krabičky (přerušení smyčky na LID_PIN) a dvě tlačítka
// (červené / zelené). Každou událost publikuje přes MQTT na veřejný broker,
// odkud ji čte web na GitHub Pages.
//
// MQTT topicy (base = "sosbox/<DEVICE_ID>"):
//   base/status   "online" / "offline"            (retained, LWT)
//   base/state    {"lid":"open|closed","red":"pressed|released",
//                  "green":"pressed|released","ts":..}  (retained – aktuální stav)
//   base/event    {"type":"lid_open|lid_closed|red|green|boot","ts":..}
//   base/history  [ ...posledních HISTORY_SIZE událostí... ] (retained)
//   base/cmd      příkazy z webu: "ping" -> zařízení odpoví stavem
//                                 "reset" -> smaže historii událostí

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiManager.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include <Preferences.h>

#include "config.h"
#include "secrets.h"

// ---------------------------------------------------------------------------
static const String BASE_TOPIC = String("sosbox/") + DEVICE_ID;
static const String T_STATUS   = BASE_TOPIC + "/status";
static const String T_STATE    = BASE_TOPIC + "/state";
static const String T_EVENT    = BASE_TOPIC + "/event";
static const String T_HISTORY  = BASE_TOPIC + "/history";
static const String T_CMD      = BASE_TOPIC + "/cmd";

WiFiClientSecure net;
PubSubClient mqtt(net);
WiFiManager wm;

// ---------------------------------------------------------------------------
//  Debounce vstupu
// ---------------------------------------------------------------------------
struct DebouncedInput {
  uint8_t  pin;
  uint32_t debounceMs;
  bool     stable;       // stabilní úroveň (true = HIGH)
  bool     lastRaw;
  uint32_t lastChange;

  void begin() {
    pinMode(pin, INPUT_PULLUP);
    stable = lastRaw = digitalRead(pin);
    lastChange = millis();
  }

  // Vrací true, pokud se stabilní stav právě změnil.
  bool update() {
    bool raw = digitalRead(pin);
    if (raw != lastRaw) {
      lastRaw = raw;
      lastChange = millis();
    }
    if (raw != stable && millis() - lastChange >= debounceMs) {
      stable = raw;
      return true;
    }
    return false;
  }
};

DebouncedInput lid   {LID_PIN,   LID_DEBOUNCE_MS};
DebouncedInput red   {RED_PIN,   BUTTON_DEBOUNCE_MS};
DebouncedInput green {GREEN_PIN, BUTTON_DEBOUNCE_MS};

// ---------------------------------------------------------------------------
//  Fronta událostí (aby se nic neztratilo, když zrovna není spojení)
//  + historie posledních událostí
// ---------------------------------------------------------------------------
struct Event {
  char     type[12];
  time_t   ts;       // unix čas (0 = čas ještě není z NTP)
  uint32_t uptime;   // ms od startu
};

static Event history[HISTORY_SIZE];
static int   historyCount = 0;
static int   historyHead  = 0;   // index nejstarší položky

static Event pending[HISTORY_SIZE];
static int   pendingCount = 0;

static bool  historyDirty = false;
static bool  stateDirty   = true;

// Přepínací stav tlačítek: stisk -> "zmáčknuto", další stisk -> "nezmáčknuto".
// Ukládá se do flash (NVS), takže vydrží i restart / výpadek napájení.
Preferences prefs;
static bool redOn   = false;
static bool greenOn = false;

static uint32_t redToggledAt   = 0;
static uint32_t greenToggledAt = 0;
static uint32_t bothHeldSince  = 0;   // od kdy jsou držena obě tlačítka (0 = nejsou)

void toggleButton(bool &on, const char *key, uint32_t &toggledAt) {
  on = !on;
  prefs.putBool(key, on);
  toggledAt = millis();
  stateDirty = true;
}

bool lidIsOpen() { return lid.stable == HIGH; }

time_t nowEpoch() {
  time_t t = time(nullptr);
  return t > 1700000000 ? t : 0;   // dokud není NTP, vracíme 0
}

void pushEvent(const char *type) {
  Event e{};
  strncpy(e.type, type, sizeof(e.type) - 1);
  e.ts = nowEpoch();
  e.uptime = millis();

  // historie (kruhový buffer)
  int idx = (historyHead + historyCount) % HISTORY_SIZE;
  history[idx] = e;
  if (historyCount < HISTORY_SIZE) historyCount++;
  else historyHead = (historyHead + 1) % HISTORY_SIZE;
  historyDirty = true;

  // fronta k odeslání
  if (pendingCount < HISTORY_SIZE) pending[pendingCount++] = e;

  Serial.printf("[EVENT] %s  ts=%ld\n", type, (long)e.ts);
}

void eventToJson(const Event &e, JsonObject o) {
  o["type"] = e.type;
  if (e.ts) o["ts"] = (long long)e.ts;
  o["uptime"] = e.uptime;
}

// Události zaznamenané před synchronizací času dopočítáme zpětně.
void fixTimestamps() {
  time_t now = nowEpoch();
  if (!now) return;
  uint32_t ms = millis();
  auto fix = [&](Event &e) {
    if (!e.ts) e.ts = now - (time_t)((ms - e.uptime) / 1000);
  };
  for (int i = 0; i < historyCount; i++) fix(history[(historyHead + i) % HISTORY_SIZE]);
  for (int i = 0; i < pendingCount; i++) fix(pending[i]);
}

// ---------------------------------------------------------------------------
//  MQTT publikování
// ---------------------------------------------------------------------------
bool publishJson(const String &topic, JsonDocument &doc, bool retained) {
  String out;
  serializeJson(doc, out);
  return mqtt.publish(topic.c_str(), out.c_str(), retained);
}

bool publishState() {
  JsonDocument doc;
  doc["lid"] = lidIsOpen() ? "open" : "closed";
  doc["red"] = redOn ? "pressed" : "released";
  doc["green"] = greenOn ? "pressed" : "released";
  doc["ts"] = (long long)nowEpoch();
  doc["uptime"] = millis();
  doc["rssi"] = WiFi.RSSI();
  doc["ip"] = WiFi.localIP().toString();
  return publishJson(T_STATE, doc, true);
}

bool publishHistory() {
  JsonDocument doc;
  JsonArray arr = doc.to<JsonArray>();
  for (int i = 0; i < historyCount; i++) {
    eventToJson(history[(historyHead + i) % HISTORY_SIZE], arr.add<JsonObject>());
  }
  return publishJson(T_HISTORY, doc, true);
}

void flushPending() {
  if (!mqtt.connected()) return;
  fixTimestamps();

  int sent = 0;
  while (sent < pendingCount) {
    JsonDocument doc;
    eventToJson(pending[sent], doc.to<JsonObject>());
    if (!publishJson(T_EVENT, doc, false)) break;
    sent++;
  }
  if (sent) {
    memmove(pending, pending + sent, (pendingCount - sent) * sizeof(Event));
    pendingCount -= sent;
  }

  if (stateDirty && publishState()) stateDirty = false;
  if (historyDirty && publishHistory()) historyDirty = false;
}

void onMqttMessage(char *topic, byte *payload, unsigned int len) {
  String msg;
  msg.reserve(len);
  for (unsigned int i = 0; i < len; i++) msg += (char)payload[i];
  Serial.printf("[MQTT] %s: %s\n", topic, msg.c_str());

  if (msg == "ping") {
    stateDirty = historyDirty = true;
  } else if (msg == "reset") {
    // smaže historii i neodeslané události, zapíše jen záznam o resetu
    historyCount = historyHead = pendingCount = 0;
    pushEvent("reset");
    stateDirty = true;
  }
}

// ---------------------------------------------------------------------------
//  WiFi + MQTT připojení (neblokující)
// ---------------------------------------------------------------------------
// Drž červené + zelené tlačítko při startu 3 s -> smaže uloženou Wi-Fi.
// Drž červené + zelené tlačítko WIFI_RESET_HOLD_MS (kdykoli, i při startu)
// -> smaže uloženou Wi-Fi a restartuje (pak se otevře portál SOS-box-setup).
void checkWifiReset() {
  if (red.stable != LOW || green.stable != LOW) {
    bothHeldSince = 0;
    return;
  }
  if (!bothHeldSince) bothHeldSince = millis();
  if (millis() - bothHeldSince < WIFI_RESET_HOLD_MS) return;

  // Stisky, kterými držení začalo, nemají přepnout stav tlačítek -> vrátit zpět.
  uint32_t window = millis() - bothHeldSince + 1000;
  if (redToggledAt && millis() - redToggledAt < window) {
    redOn = !redOn;
    prefs.putBool("red", redOn);
  }
  if (greenToggledAt && millis() - greenToggledAt < window) {
    greenOn = !greenOn;
    prefs.putBool("green", greenOn);
  }

  Serial.println("[WiFi] Obě tlačítka držena 3 s – mažu uloženou Wi-Fi a restartuji...");
  if (mqtt.connected()) mqtt.publish(T_STATUS.c_str(), "offline", true);
  wm.resetSettings();
  delay(500);
  ESP.restart();
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);

  wm.setConfigPortalBlocking(false);              // krabička hlídá i během portálu
  wm.setConfigPortalTimeout(WIFI_PORTAL_TIMEOUT_S);
  wm.setConnectTimeout(20);
  wm.setTitle("SOS box");
  wm.setShowInfoUpdate(false);

  Serial.println("[WiFi] Připojuji k uložené Wi-Fi ...");
  if (wm.autoConnect(WIFI_AP_NAME, strlen(WIFI_AP_PASSWORD) ? WIFI_AP_PASSWORD : nullptr)) {
    Serial.printf("[WiFi] Připojeno k %s, IP %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
  } else {
    Serial.printf("[WiFi] Spuštěn konfigurační portál: připoj se k síti \"%s\" (http://192.168.4.1)\n", WIFI_AP_NAME);
  }
}

// Když Wi-Fi dlouho nejede a portál neběží, restart (znovu nabídne portál).
void maintainWifi() {
  static uint32_t offlineSince = 0;
  wm.process();
  if (WiFi.status() == WL_CONNECTED || wm.getConfigPortalActive()) {
    offlineSince = 0;
    return;
  }
  if (!offlineSince) offlineSince = millis();
  if (millis() - offlineSince > WIFI_RESTART_AFTER_MS) {
    Serial.println("[WiFi] Dlouho bez spojení, restartuji...");
    ESP.restart();
  }
}

void maintainMqtt() {
  static uint32_t lastAttempt = 0;
  if (WiFi.status() != WL_CONNECTED || mqtt.connected()) return;
  if (millis() - lastAttempt < 5000) return;
  lastAttempt = millis();

  String clientId = String("sosbox-") + DEVICE_ID + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  Serial.printf("[MQTT] Připojuji k %s:%d ...\n", MQTT_HOST, MQTT_PORT);

  // LWT: když zařízení vypadne, broker sám publikuje "offline"
  if (mqtt.connect(clientId.c_str(), nullptr, nullptr,
                   T_STATUS.c_str(), 1, true, "offline")) {
    Serial.println("[MQTT] Připojeno");
    mqtt.publish(T_STATUS.c_str(), "online", true);
    mqtt.subscribe(T_CMD.c_str());
    stateDirty = historyDirty = true;
  } else {
    Serial.printf("[MQTT] Chyba %d, zkusím znovu za 5 s\n", mqtt.state());
  }
}

// ---------------------------------------------------------------------------
//  LED: bliká = není spojení, svítí = víko otevřené, zhasnuto = vše OK
// ---------------------------------------------------------------------------
void updateLed() {
  bool online = mqtt.connected();
  bool on;
  if (bothHeldSince)    on = (millis() / 80) % 2;   // drží se obě tlačítka -> reset Wi-Fi
  else if (!online)     on = (millis() / 250) % 2;
  else if (lidIsOpen()) on = true;
  else                  on = false;
  digitalWrite(LED_PIN, on);
}

// ---------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== SOS box ===");
  Serial.printf("Topic: %s/#\n", BASE_TOPIC.c_str());

  pinMode(LED_PIN, OUTPUT);
  lid.begin();
  red.begin();
  green.begin();

  configTzTime(TZ_INFO, "pool.ntp.org", "time.google.com");

  net.setInsecure();               // TLS bez ověření certifikátu brokeru
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(4096);
  mqtt.setKeepAlive(30);
  mqtt.setCallback(onMqttMessage);

  prefs.begin("sosbox", false);
  redOn   = prefs.getBool("red", false);
  greenOn = prefs.getBool("green", false);

  connectWifi();

  pushEvent("boot");
  if (lidIsOpen()) pushEvent("lid_open");
}

void loop() {
  if (lid.update()) {
    pushEvent(lidIsOpen() ? "lid_open" : "lid_closed");
    stateDirty = true;
  }
  // do logu jde jen stisk, stav (stisknuto/puštěno) se posílá v base/state
  // každý stisk: záznam do logu + přepnutí stavu zmáčknuto/nezmáčknuto
  if (red.update() && red.stable == LOW) {
    pushEvent("red");
    toggleButton(redOn, "red", redToggledAt);
  }
  if (green.update() && green.stable == LOW) {
    pushEvent("green");
    toggleButton(greenOn, "green", greenToggledAt);
  }
  checkWifiReset();

  maintainWifi();
  maintainMqtt();
  mqtt.loop();
  flushPending();
  updateLed();

  // každou minutu obnovíme stav (RSSI, uptime)
  static uint32_t lastState = 0;
  if (millis() - lastState > 60000) {
    lastState = millis();
    stateDirty = true;
  }

  delay(5);
}
