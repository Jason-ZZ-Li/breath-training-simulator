#include <Wire.h>

// Sensirion SDP800 / SDP810. Continuous differential pressure, average till read.
// Nano: SDA = A4, SCL = A5. Sensor VDD 5V, GND common. Pins: 1 SCL, 2 VDD, 3 GND, 4 SDA.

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

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(100000);
  delay(30);

  for (uint8_t i = 0; i < sizeof(kAddrs); i++) {
    if (writeCommand(kAddrs[i], kStartDiffPressure)) {
      gAddr = kAddrs[i];
      break;
    }
  }

  if (gAddr) {
    Serial.print("SDP800 addr 0x");
    Serial.println(gAddr, HEX);
  } else {
    Serial.println("SDP800 not found");
  }
  delay(20);
}

void loop() {
  if (!gAddr) {
    delay(1000);
    return;
  }

  if (Wire.requestFrom(gAddr, (uint8_t)9) != 9) {
    Serial.println("read failed");
    delay(200);
    return;
  }

  uint8_t raw[9];
  for (uint8_t i = 0; i < 9; i++) {
    raw[i] = Wire.read();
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
  delay(100);
}
