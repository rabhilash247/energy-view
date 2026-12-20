# HomeView hardware prototype

Two ESP8266 light controllers (Home A and Home B) and a 12V battery monitor for the EV charging station.

| File | What it is |
|---|---|
| `schematic.svg` | Wiring schematic for both homes and the EV station |
| `esp8266_home_a/esp8266_home_a.ino` | Home A board firmware (Home A WiFi, Home A token) |
| `esp8266_home_b/esp8266_home_b.ino` | Home B board firmware (Home B WiFi, Home B token) |
| `../supabase/migrations/0015_esp_devices.sql` | Table that links each board to one Light appliance |
| `../supabase/functions/esp-device/index.ts` | Cloud endpoint the boards call |

## How the app controls the LED

1. The Light switch in the HomeView app already writes `appliances.power_on`. No app code changes are needed.
2. Each ESP8266 joins its own home's WiFi. Every 5 seconds it POSTs its relay state to the `esp-device` function with its device token.
3. The function returns the current `power_on` value for that board's Light. The board sets its relay to match, which switches the 12V LED. It also returns `true` while that home is sharing energy with a neighbour (a share offer still within its duration and not cancelled, or an accepted neighbour request), so the LED lights even though the Light switch in the app stays where it was.

The boards call out to the cloud, so the app can reach them from any network. Expect up to about 5 seconds of delay between a switch press and the relay.

## Parts

Per home (Home A and Home B):

- ESP8266 NodeMCU v2 (ESP-12E), 1
- 5V 1-channel relay module, optocoupler, active LOW, 1
- Buck converter 12V to 5V, 3 A (LM2596 or MP1584), 1
- 12V battery pack for the home, sized for the LED load, 1
- 5 A inline fuse with holder, 1
- 12V LED light or strip, 1. The relay contacts must be rated above the LED current (10 A is typical).
- 18 to 20 AWG wire for power, 22 to 24 AWG for signal, heat-shrink, an enclosure

EV charging station (case 3):

- 12V battery pack, 1
- Buck converter 12V to 5V, 1
- ESP8266, 1 (its code is not in this folder yet)
- 16x2 LCD with I2C backpack (PCF8574, usually address 0x27), 1
- Resistors: 150 kΩ and 10 kΩ, 1% tolerance, 1 each
- Bidirectional I2C logic level shifter, 3.3 V to 5 V (BSS138 type, 2 channels or more), 1

## Wiring: Home A and Home B (same except the signal pin)

| From | To | Wire | Note |
|---|---|---|---|
| Battery + | Fuse input | Red | |
| Fuse output | Buck IN+ | Red | |
| Fuse output | Relay COM | Red | 12V for the LED |
| Battery − | Buck IN− | Black | |
| Buck OUT+ (5V) | ESP8266 VIN | Orange | |
| Buck OUT− (GND) | ESP8266 GND | Black | |
| ESP8266 VIN | Relay VCC | Orange | Relay powered from the 5V rail |
| ESP8266 GND | Relay GND | Black | |
| ESP8266 D5 (GPIO14) on Home A, D1 (GPIO5) on Home B | Relay IN | Blue | Signal |
| Relay NO | LED + | Red | |
| LED − | Battery − | Black | |

The relay is active LOW. The board starts with the relay off. If the LED is on when the app says off, set `RELAY_ACTIVE_LOW = false` in the sketch.

Some 5V relay modules don't fully release when driven from a 3.3 V pin, so the relay stays on even when the app says off. If yours does that and the module has a JD-VCC jumper, remove the jumper. Then feed JD-VCC from the 5V rail and VCC from the ESP8266's 3V3 pin. If there is no jumper, use a relay module rated for a 3.3 V trigger. The Home A sketch releases the pin for off to avoid this.

## Wiring: EV station battery monitor

| From | To | Wire | Note |
|---|---|---|---|
| Battery + | Fuse, then Buck IN+ | Red | Fuse on the + wire |
| Battery − | Buck IN−, divider bottom, ESP8266 GND, LCD GND, level shifter GND | Black | Common ground |
| Buck OUT+ (5V) | ESP8266 VIN, LCD VCC, level shifter HV | Orange | 5 V side |
| ESP8266 3V3 | Level shifter LV | Orange | 3.3 V side |
| Battery + | 150 kΩ, then the divider node | Red | |
| Divider node | 10 kΩ to GND, and ESP8266 A0 | Blue | At 14.4 V the node reads 0.9 V |
| ESP8266 D2 (GPIO4) | Level shifter LV1, then HV1 to LCD SDA | Blue | |
| ESP8266 D1 (GPIO5) | Level shifter LV2, then HV2 to LCD SCL | Blue | |

The LCD's I2C backpack pulls SDA and SCL up to its 5 V supply. The ESP8266 pins are 3.3 V only, so the level shifter keeps 5 V off them.

Check the divider before you connect A0. A bare ESP-12E accepts 0 to 1.0 V on A0. Many NodeMCU and D1 mini boards add their own divider, which changes the maximum input. Read your board's documentation first.

## Mains safety

The LED runs on the 12V side only. Do not switch 230 V mains with this kit. If you want a mains lamp, use a relay or contactor rated for mains, inside a proper enclosure, and have a qualified electrician install it.

## Setup, once

Run these from the repo root (`HomeView/`), against the Supabase project you own.

1. Apply the migration and deploy the function. The `--no-verify-jwt` flag is needed because the boards send a device token, not a user login. `supabase/config.toml` also sets this.

   ```bash
   npx supabase db push
   npx supabase functions deploy esp-device --no-verify-jwt
   ```

2. Generate one token per board. Keep each token private.

   ```bash
   openssl rand -hex 32
   ```

3. Hash each token. The database stores only the hash.

   ```bash
   printf '%s' 'PASTE_THE_TOKEN' | shasum -a 256 | cut -d' ' -f1
   ```

4. In the Supabase SQL editor, find each home's Light appliance.

   ```sql
   select h.id as home_id, h.name as home, a.id as appliance_id
   from public.homes h
   join public.appliances a on a.home_id = h.id and a.type = 'light'
   order by h.name;
   ```

   If a home has no Light row, create one first.

   ```sql
   insert into public.appliances (home_id, type, name, rated_kw, power_on)
   values ('<HOME_ID>', 'light', 'Light', 0.15, false);
   ```

5. Link each board to its Light. Use the IDs from step 4 and the hashes from step 3.

   ```sql
   insert into public.esp_devices (home_id, appliance_id, name, token_hash) values
     ('<HOME_A_ID>', '<HOME_A_LIGHT_APPLIANCE_ID>', 'Home A light', '<HOME_A_TOKEN_SHA256>'),
     ('<HOME_B_ID>', '<HOME_B_LIGHT_APPLIANCE_ID>', 'Home B light', '<HOME_B_TOKEN_SHA256>');
   ```

## Fill in each sketch

Edit the config block at the top of each `.ino` file:

| Constant | Value |
|---|---|
| `WIFI_SSID`, `WIFI_PASSWORD` | That home's WiFi name and password. The ESP8266 only supports 2.4 GHz. |
| `CLOUD_URL` | `https://<your-project-ref>.supabase.co/functions/v1/esp-device` |
| `DEVICE_TOKEN` | The token from setup step 2 for that home. Use a different token per board. |

Never put the service-role key on a board.

## Flash each board

1. In the Arduino IDE, install the board package "esp8266" by ESP8266 Community (version 3.x).
2. Install the library "ArduinoJson" by Benoit Blanchon (version 6.x).
3. Select the board "NodeMCU 1.0 (ESP-12E Module)" and upload speed 115200.
4. Open `esp8266_home_a.ino`, fill in the config, and upload it to the Home A board. Repeat with `esp8266_home_b.ino` for the Home B board.
5. Open the serial monitor at 115200 baud. You should see `WiFi OK`, then `light -> ON` or `light -> OFF` after you toggle the Light in the app.

## Checks

- The serial monitor shows `WiFi OK` and no `cloud HTTP` errors.
- Toggle the Light off and on in the app. The relay clicks within about 5 seconds. An entry appears in the activity log.
- `esp_devices.last_seen_at` keeps updating for each board.

| Symptom | Likely cause |
|---|---|
| `cloud HTTP 401` | Token not hashed into `esp_devices`, or a typo in `DEVICE_TOKEN` |
| `cloud HTTP 404` | Wrong `appliance_id` in `esp_devices` |
| `cloud HTTP 500` with a missing-relation error | Migration `0015` not applied |
| `WiFi failed` | Wrong SSID or password, or the router is on 5 GHz only |
| Brief click or LED flicker at power-up | GPIO states are undefined until `setup()` runs. Harmless. |

## Security notes

- Each board holds only its own device token. The database stores the SHA-256 hash, never the token.
- The sketches call `client.setInsecure()`, which skips TLS certificate checks. This is fine for a prototype. For production, pin the Supabase certificate.
- WiFi passwords and tokens are stored in plain text in each `.ino` file and on the board. Do not commit filled-in sketches to git.
- To revoke a board, delete its row from `esp_devices` in the SQL editor, then create a new token for it.

## Timing and quota

Each board polls every 5 seconds. That is about 1.04 million function calls a month for two boards, which is above the free-plan allowance. Set `POLL_INTERVAL_MS` to 15000 on the free plan, which brings it to about 345,000 a month.

## Not included yet

- EV station firmware (the LCD battery percentage code)
- A physical push button on the board for manual override
- A device status indicator in the app
