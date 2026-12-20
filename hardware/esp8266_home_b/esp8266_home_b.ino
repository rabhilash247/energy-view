/*
 * HomeView - Home B light controller
 * Board: ESP8266 (NodeMCU / ESP-12E)   Relay: 5V 1-channel module on D1
 * Load:  12V LED light switched through the relay
 *
 * Behaviour
 *  - Joins Home B's WiFi (WIFI_SSID / WIFI_PASSWORD below).
 *  - Every POLL_INTERVAL_MS it POSTs its relay state to the HomeView cloud and
 *    reads back the Light switch set in the HomeView app.
 *  - Drives the relay to match. If WiFi or the cloud is down it keeps the last
 *    state, so the light does not flicker.
 *  - Onboard LED: ON = last cloud sync worked, OFF = it did not.
 *
 * Arduino IDE setup
 *  - Boards Manager: "esp8266" by ESP8266 Community, version 3.x
 *  - Board: "NodeMCU 1.0 (ESP-12E Module)", Upload Speed 115200
 *  - Library Manager: "ArduinoJson" by Benoit Blanchon, version 6.x
 */

#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>

// ============================== HOME B CONFIG ==============================
// Replace every REPLACE_... value before flashing.
const char* HOME_NAME     = "Home B";
const char* WIFI_SSID     = "REPLACE_HOME_B_WIFI_SSID";
const char* WIFI_PASSWORD = "REPLACE_HOME_B_WIFI_PASSWORD";

// Your Supabase project's esp-device function URL.
// Do NOT put the service-role key on the board.
const char* CLOUD_URL     = "https://REPLACE_PROJECT_REF.supabase.co/functions/v1/esp-device";

// Home B's device token: generate once with `openssl rand -hex 32`.
// The database stores only its SHA-256 hash. Use a different token from Home A.
const char* DEVICE_TOKEN  = "REPLACE_HOME_B_DEVICE_TOKEN";

const uint8_t RELAY_PIN          = D1;    // GPIO5 -> relay IN
const bool    RELAY_ACTIVE_LOW   = true;  // most 5V relay boards close when IN is LOW
const unsigned long POLL_INTERVAL_MS = 5000;
// ===========================================================================

const uint8_t STATUS_LED = LED_BUILTIN;   // GPIO2, active LOW on NodeMCU
const int STATUS_ON  = LOW;
const int STATUS_OFF = HIGH;

bool lightOn = false;        // state currently applied to the relay
bool firstPoll = true;
unsigned long lastPoll = 0;
unsigned int failCount = 0;

void setRelay(bool on) {
  // Energise the relay coil when 'on', respecting the board's polarity.
  digitalWrite(RELAY_PIN, (on == RELAY_ACTIVE_LOW) ? LOW : HIGH);
}

bool connectWiFi() {
  const unsigned long timeoutMs = 20000;
  Serial.printf("\n[%s] WiFi: connecting to \"%s\"", HOME_NAME, WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  bool blinkOn = false;
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < timeoutMs) {
    blinkOn = !blinkOn;
    digitalWrite(STATUS_LED, blinkOn ? STATUS_ON : STATUS_OFF);
    delay(250);
    Serial.print('.');
  }

  digitalWrite(STATUS_LED, STATUS_OFF);
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[%s] WiFi OK, IP %s\n", HOME_NAME, WiFi.localIP().toString().c_str());
    return true;
  }
  Serial.printf("\n[%s] WiFi failed, will retry\n", HOME_NAME);
  return false;
}

// Returns true when the cloud answered. desiredOn receives the app's Light state.
bool syncWithCloud(bool reportedOn, bool& desiredOn) {
  WiFiClientSecure client;
  client.setInsecure();    // prototype: skips certificate verification (see hardware/README.md)
  client.setTimeout(8000);

  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, CLOUD_URL)) {
    Serial.printf("[%s] HTTP begin failed\n", HOME_NAME);
    return false;
  }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Token", DEVICE_TOKEN);

  String body = String("{\"relay_on\":") + (reportedOn ? "true" : "false") + "}";
  int code = http.POST(body);
  String response = (code > 0) ? http.getString() : String("");
  http.end();

  if (code != 200) {
    Serial.printf("[%s] cloud HTTP %d %s\n", HOME_NAME, code, response.c_str());
    return false;
  }

  DynamicJsonDocument doc(384);
  if (deserializeJson(doc, response) || !doc.containsKey("power_on")) {
    Serial.printf("[%s] unexpected cloud reply: %s\n", HOME_NAME, response.c_str());
    return false;
  }
  desiredOn = doc["power_on"].as<bool>();
  return true;
}

void setup() {
  Serial.begin(115200);
  delay(100);

  pinMode(RELAY_PIN, OUTPUT);
  setRelay(false);                       // start with the light OFF
  pinMode(STATUS_LED, OUTPUT);
  digitalWrite(STATUS_LED, STATUS_OFF);

  Serial.printf("\n[%s] HomeView light controller starting\n", HOME_NAME);
  connectWiFi();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWiFi();
    return;
  }

  if (firstPoll || millis() - lastPoll >= POLL_INTERVAL_MS) {
    firstPoll = false;
    lastPoll = millis();

    bool desiredOn = lightOn;
    if (syncWithCloud(lightOn, desiredOn)) {
      failCount = 0;
      digitalWrite(STATUS_LED, STATUS_ON);
      if (desiredOn != lightOn) {
        lightOn = desiredOn;
        setRelay(lightOn);
        Serial.printf("[%s] light -> %s\n", HOME_NAME, lightOn ? "ON" : "OFF");
      }
    } else {
      failCount++;
      digitalWrite(STATUS_LED, STATUS_OFF);
      Serial.printf("[%s] cloud unreachable (%u in a row), light stays %s\n",
                    HOME_NAME, failCount, lightOn ? "ON" : "OFF");
      if (failCount >= 120) {            // about 10 minutes of failures
        Serial.println("Too many failures, restarting board");
        ESP.restart();
      }
    }
  }
  delay(20);
}
