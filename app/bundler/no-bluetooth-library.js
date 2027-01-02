// Stands in for react-native-ble-plx in a build that may not use it. See real-units.js.

class BleManager {
  constructor() {
    throw new Error('Real units are switched off in this build.');
  }
}

module.exports = { BleManager };
