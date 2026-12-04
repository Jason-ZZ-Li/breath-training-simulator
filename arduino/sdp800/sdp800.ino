#include <Wire.h>

// Sensirion SDP800 / SDP810. Continuous differential pressure, average till read.
// Nano: SDA = A4, SCL = A5. Pins: 1 SCL, 2 VDD, 3 GND, 4 SDA.
// Address 0x25 answered. Do not send a soft reset before the start command.

static const uint8_t kAddrs[] = {0x25, 0x26};
static const uint16_t kStartDiffPressure = 0x3615;
static uint8_t gAddr = 0;

static uint8_t crc8(const uint8_t *data, uint8_t len) {
  uint8_t crc = 0xFF;
  for (uint8_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (uint8_t bit = 0; bit < 8; bit++) {
      if (crc & 0x80) {
        crc = (uint8_t)((crc << 1) ^ 0x31);
      } else {
        crc <<= 1;
      }
    }
  }
  return crc;
}

static bool writeCommand(uint8_t addr, uint16_t command) {
  Wire.beginTransmission(addr);
  Wire.write((uint8_t)(command >> 8));
  Wire.write((uint8_t)(command & 0xFF));
  return Wire.endTransmission() == 0;
}

static void scanBus() {
  Serial.print("I2C");
  uint8_t found = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.print(" 0x");
      Serial.print(addr, HEX);
      found++;
    }
  }
  if (!found) Serial.print(" none");
  Serial.println();
}

static bool readFrame(uint8_t addr, uint8_t raw[9]) {
  if (Wire.requestFrom(addr, (uint8_t)9) != 9) return false;
  for (uint8_t i = 0; i < 9; i++) raw[i] = Wire.read();
  return true;
}

static bool connectSensor() {
  for (uint8_t i = 0; i < sizeof(kAddrs); i++) {
    const uint8_t addr = kAddrs[i];
    uint8_t raw[9];
    bool started = writeCommand(addr, kStartDiffPressure);
    if (!started) {
      writeCommand(addr, 0x3FF9);
      delay(20);
      started = writeCommand(addr, kStartDiffPressure);
    }
    if (started || readFrame(addr, raw)) {
      gAddr = addr;
      Serial.print("SDP800 addr 0x");
      Serial.println(gAddr, HEX);
      return true;
    }
  }
  gAddr = 0;
  Serial.println("SDP800 not found");
  scanBus();
  return false;
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(50000);
  delay(80);
  connectSensor();
  delay(20);
}

void loop() {
  if (!gAddr) {
    delay(1000);
    connectSensor();
    return;
  }

  uint8_t raw[9];
  if (!readFrame(gAddr, raw)) {
    Serial.println("read failed");
    gAddr = 0;
    delay(200);
    return;
  }

  const bool crcOk = crc8(raw, 2) == raw[2] && crc8(raw + 3, 2) == raw[5] && crc8(raw + 6, 2) == raw[8];
  const int16_t dpRaw = (int16_t)((raw[0] << 8) | raw[1]);
  const int16_t tempRaw = (int16_t)((raw[3] << 8) | raw[4]);
  const int16_t scale = (int16_t)((raw[6] << 8) | raw[7]);
  const float pascal = scale == 0 ? 0.0f : (float)dpRaw / (float)scale;
  const float celsius = (float)tempRaw / 200.0f;

  Serial.print(pascal, 2);
  Serial.print(',');
  Serial.print(celsius, 2);
  Serial.print(',');
  Serial.print(dpRaw);
  Serial.print(',');
  Serial.print(scale);
  Serial.print(',');
  Serial.println(crcOk ? "ok" : "crc");
  delay(20);
}
