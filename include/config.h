#pragma once

// ---------------------------------------------------------------------------
//  Zapojení (všechny vstupy používají interní pull-up, druhý konec na GND)
// ---------------------------------------------------------------------------
//  LID_PIN   – smyčka drátu / jazýčkový kontakt mezi pinem a GND.
//              Krabička zavřená = smyčka spojená = LOW.
//              Krabička otevřená = smyčka přerušená = HIGH  -> poplach.
//  RED_PIN   – červené tlačítko mezi pinem a GND (stisk = LOW).
//  GREEN_PIN – zelené tlačítko mezi pinem a GND (stisk = LOW).
//  LED_PIN   – vestavěná LED (bliká bez spojení, svítí při otevřeném víku).
// ---------------------------------------------------------------------------
#define LID_PIN    27
#define RED_PIN    25
#define GREEN_PIN  26
#define LED_PIN     2

// ---------------------------------------------------------------------------
//  Wi-Fi Manager – když ESP32 nezná Wi-Fi (nebo se nepřipojí), vytvoří
//  vlastní síť WIFI_AP_NAME. Připoj se k ní telefonem, otevře se stránka
//  s výběrem Wi-Fi. Reset uložené Wi-Fi: drž červené + zelené tlačítko
//  kdykoli aspoň WIFI_RESET_HOLD_MS (LED při držení rychle bliká).
// ---------------------------------------------------------------------------
#define WIFI_AP_NAME          "SOS-box-setup"
#define WIFI_AP_PASSWORD      ""        // prázdné = otevřená síť (min. 8 znaků jinak)
#define WIFI_PORTAL_TIMEOUT_S 180       // jak dlouho portál běží, pak zkouší znovu
#define WIFI_RESET_HOLD_MS    3000      // držení obou tlačítek pro reset Wi-Fi
#define WIFI_RESTART_AFTER_MS (10UL * 60UL * 1000UL)  // restart po 10 min bez Wi-Fi

#define BUTTON_DEBOUNCE_MS  50
#define LID_DEBOUNCE_MS    200

// ---------------------------------------------------------------------------
//  MQTT broker – veřejný broker HiveMQ. Web na GitHub Pages se k němu
//  připojuje přes WebSocket (wss://broker.hivemq.com:8884/mqtt).
// ---------------------------------------------------------------------------
#define MQTT_HOST  "broker.hivemq.com"
#define MQTT_PORT  8883            // MQTT přes TLS

// Kolik posledních událostí si zařízení pamatuje (posílá se webu jako historie)
#define HISTORY_SIZE 25

// Časová zóna pro NTP (Praha, letní/zimní čas)
#define TZ_INFO "CET-1CEST,M3.5.0,M10.5.0/3"
