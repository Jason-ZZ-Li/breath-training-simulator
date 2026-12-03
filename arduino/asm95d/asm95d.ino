#include <Wire.h>

// ASM95D-010 on a classic Nano: SDA = A4, SCL = A5.
// Differential ±10 inH2O. I2C data fetch, 14-bit pressure, 11-bit temperature.
// Prints milliseconds,pressurePa,tempC so the compare page can read it.

static const uint8_t kAddrs[] = {0x28, 0x38, 0x48};
static const float kFullScalePa = 10.0f * 249.0889f;
static uint8_t gAddr = 0;

static bool present(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

static uint8_t findSensor() {
  for (uint8_t i = 0; i < sizeof(kAddrs); i++) {
    if (present(kAddrs[i])) return kAddrs[i];
  }
  return 0;
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(100000);
  delay(40);
  gAddr = findSensor();
  if (gAddr) {
    Serial.print("ASM95D addr 0x");
    Serial.println(gAddr, HEX);
  } else {
    Serial.println("ASM95D not found");
  }
}

void loop() {
  if (!gAddr) {
    delay(400);
    gAddr = findSensor();
    Serial.println(gAddr ? "ASM95D found" : "ASM95D not found");
    return;
  }

  if (Wire.requestFrom(gAddr, (uint8_t)4) != 4) {
    Serial.println("read failed");
    gAddr = 0;
    delay(200);
    return;
  }

  const uint8_t b0 = Wire.read();
  const uint8_t b1 = Wire.read();
  const uint8_t b2 = Wire.read();
  const uint8_t b3 = Wire.read();
  const uint16_t rawPressure = ((uint16_t)(b0 & 0x3F) << 8) | b1;
  const uint16_t rawTemp = (((uint16_t)b2 << 8) | b3) >> 5;
  const float pascal = ((rawPressure - 1638.0f) * (2.0f * kFullScalePa)) / (0.8f * 16384.0f) - kFullScalePa;
  const float celsius = (rawTemp * 200.0f) / 2047.0f - 50.0f;

  Serial.print(millis());
  Serial.print(',');
  Serial.print(pascal, 3);
  Serial.print(',');
  Serial.println(celsius, 2);
  delay(10);
}
