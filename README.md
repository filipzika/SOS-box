# SOS box

ESP32 schované v krabičce hlídá **otevření víka** a dvě tlačítka (**červené** a **zelené**).
Každá událost se odešle přes MQTT a okamžitě se zobrazí na webu běžícím na GitHub Pages.

```
ESP32 ──MQTT/TLS──▶ broker.hivemq.com ◀──WebSocket (wss)── web (GitHub Pages)
```

## Zapojení

Všechny vstupy používají interní pull-up, druhý vývod jde na **GND**.

| Funkce            | GPIO | Zapojení                                             |
|-------------------|------|------------------------------------------------------|
| Smyčka víka       | 27   | drát / jazýčkový kontakt GPIO27 ↔ GND (zavřeno = spojeno) |
| Červené tlačítko  | 25   | tlačítko GPIO25 ↔ GND                                |
| Zelené tlačítko   | 26   | tlačítko GPIO26 ↔ GND                                |
| LED (vestavěná)   | 2    | bliká = bez spojení, svítí = víko otevřené           |

Když se smyčka přeruší (otevření krabičky), pin přejde do HIGH → odešle se poplach.
Piny jdou změnit v [`include/config.h`](include/config.h).

## Firmware (VS Code + PlatformIO)

1. Otevři složku projektu ve VS Code s rozšířením **PlatformIO IDE**.
2. Zkopíruj `include/secrets.example.h` → `include/secrets.h` a vyplň
   `DEVICE_ID` – náhodný řetězec, slouží jako „heslo“ k topicu.
3. **Upload** (šipka ve spodní liště) a pak **Serial Monitor** (115200 baud).
   Pokud se objeví `Wrong boot mode` / `Connecting.....`, drž na desce tlačítko **BOOT**,
   dokud nahrávání nezačne.

`secrets.h` je v `.gitignore`, takže se ID na GitHub nedostane.

### Nastavení Wi-Fi (Wi-Fi Manager)

1. Po prvním zapnutí ESP32 nezná žádnou Wi-Fi a vytvoří vlastní síť **`SOS-box-setup`**.
2. Připoj se k ní telefonem – otevře se stránka (případně ručně `http://192.168.4.1`).
3. **Configure WiFi** → vyber svou síť, zadej heslo, **Save**. ESP32 se připojí a údaje si pamatuje.

- Když se po startu nepřipojí k uložené Wi-Fi, portál se otevře znovu (na 3 minuty).
- Po 10 minutách bez Wi-Fi se ESP32 samo restartuje a zkusí to znovu.
- **Smazání uložené Wi-Fi:** kdykoli drž červené + zelené tlačítko 3 s (LED rychle bliká). ESP32 smaže Wi-Fi, restartuje se a otevře síť `SOS-box-setup`. Stav tlačítek se tím nepřepne.

### MQTT topicy (`sosbox/<DEVICE_ID>/…`)

| Topic     | Obsah                                                   |
|-----------|---------------------------------------------------------|
| `status`  | `online` / `offline` (retained, LWT)                    |
| `state`   | `{"lid":"open\|closed","red":"pressed\|released","green":…,"rssi":…}` (retained) |
| `event`   | `{"type":"lid_open\|lid_closed\|red\|green\|boot","ts":…}` |
| `history` | posledních 25 událostí (retained)                       |
| `cmd`     | `ping` → znovu pošle stav a historii, `reset` → smaže historii |

Události vzniklé bez připojení se drží ve frontě a odešlou se po obnovení spojení.

## Web (GitHub Pages)

Web je ve složce [`docs/`](docs/). V repozitáři: **Settings → Pages → Deploy from a branch → `main` / `/docs`**.

Stav krabičky: **https://filipzika.github.io/SOS-box/**

Web je napevno pro jednu krabičku – její ID je v konstantě `DEVICE_ID` v [`docs/app.js`](docs/app.js)
a musí odpovídat `DEVICE_ID` v `include/secrets.h`.

Tlačítkem **Zapnout upozornění** povolíš systémové notifikace a zvuk při otevření krabičky nebo stisku tlačítka.

## Bezpečnost

Používá se veřejný broker HiveMQ a ID krabičky je ve veřejném kódu webu – kdo otevře web
(nebo se podívá do repozitáře), uvidí události. Pro prototyp to stačí. Pro skutečně soukromé nasazení stačí v `config.h` a `docs/app.js`
změnit broker na vlastní (např. HiveMQ Cloud free tier s uživatelským jménem a heslem).

## Licence

Všechna práva vyhrazena – viz [LICENSE](LICENSE). Kód je veřejný jen pro nahlédnutí,
bez souhlasu autora ho nelze používat, kopírovat ani upravovat.
