// ESP8266 <-> phone hotspot control.
// The board joins your phone's Personal Hotspot and serves a control page.
// Open http://esp-led.local/ (or the IP printed in the Serial Monitor) in the phone's browser.

#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <ESP8266mDNS.h>
#include "secrets.h"   // WIFI_SSID and WIFI_PASSWORD

const char* MDNS_NAME = "esp-led";

// Built-in LED on NodeMCU / Wemos D1 mini is GPIO2 and is active LOW.
// Change these if your hardware wires the LED or relay differently.
const int  LED_PIN        = 2;
const bool LED_ACTIVE_LOW = true;

ESP8266WebServer server(80);
bool ledOn = false;

const char PAGE[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ESP8266 control</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; text-align: center;
         background: #111; color: #eee; margin-top: 10vh; }
  button { font-size: 1.6rem; padding: 18px 44px; margin: 10px; border: 0;
           border-radius: 14px; color: #fff; }
  #on  { background: #2e7d32; }
  #off { background: #c62828; }
  #state { font-size: 1.1rem; margin: 24px; line-height: 1.6; }
</style>
</head>
<body>
<h2>ESP8266 control</h2>
<button id="on" onclick="send('on')">ON</button>
<button id="off" onclick="send('off')">OFF</button>
<div id="state">connecting...</div>
<script>
async function send(cmd) {
  await fetch('/' + cmd);
  refresh();
}
async function refresh() {
  try {
    const r = await fetch('/status');
    const j = await r.json();
    document.getElementById('state').innerHTML =
      'LED: <b>' + (j.led ? 'ON' : 'OFF') + '</b><br>' +
      'WiFi signal: ' + j.rssi + ' dBm &middot; uptime: ' + j.uptime_s + ' s';
  } catch (e) {
    document.getElementById('state').textContent = 'No response from board';
  }
}
refresh();
setInterval(refresh, 3000);
</script>
</body>
</html>
)rawliteral";

void setLed(bool on) {
  ledOn = on;
  digitalWrite(LED_PIN, (on == LED_ACTIVE_LOW) ? LOW : HIGH);
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("Joining \"%s\"", WIFI_SSID);

  unsigned long started = millis();
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print('.');
    if (millis() - started > 20000) {   // no luck in 20 s: try again
      Serial.println("\nStill not connected, retrying");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
      started = millis();
    }
  }

  Serial.println();
  Serial.print("WiFi connected, IP: ");
  Serial.println(WiFi.localIP());
  if (MDNS.begin(MDNS_NAME)) {
    Serial.printf("Also reachable at http://%s.local/\n", MDNS_NAME);
  }
}

void handleRoot() { server.send_P(200, "text/html", PAGE); }

void handleOn() {
  setLed(true);
  server.send(200, "text/plain", "ok");
}

void handleOff() {
  setLed(false);
  server.send(200, "text/plain", "ok");
}

void handleStatus() {
  String json = "{\"led\":";
  json += ledOn ? "true" : "false";
  json += ",\"uptime_s\":" + String(millis() / 1000);
  json += ",\"rssi\":" + String(WiFi.RSSI());
  json += ",\"ip\":\"" + WiFi.localIP().toString() + "\"}";
  server.send(200, "application/json", json);
}

void handleNotFound() {
  server.send(404, "text/plain", "not found");
}

void setup() {
  Serial.begin(115200);
  delay(100);
  Serial.println();
  Serial.println("ESP8266 phone control starting");

  pinMode(LED_PIN, OUTPUT);
  setLed(false);

  connectWifi();

  server.on("/", handleRoot);
  server.on("/on", handleOn);
  server.on("/off", handleOff);
  server.on("/status", handleStatus);
  server.onNotFound(handleNotFound);
  server.begin();
  Serial.println("HTTP server ready on port 80");
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
  }
  MDNS.update();
  server.handleClient();
}
