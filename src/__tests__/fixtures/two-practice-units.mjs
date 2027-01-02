// Loaded into a spawned test server with `--import`: its practice radio finds two units, and each
// does six quick reps when its motor starts, then rests (VW-1282).

import { Workout } from '@voltras/node-sdk';
import { MockBLEAdapter } from '@voltras/node-sdk/testing';

const REPS = 6;
const QUICK_REP = {
  conSeconds: 0.4,
  holdSeconds: 0,
  eccSeconds: 0.4,
  idleSeconds: 0.1,
  romMm: 500,
};
const UNITS = ['left', 'right'].map((side) => ({
  id: `practice-${side}`,
  name: `VTR-${side}`,
  rssi: -50,
}));

MockBLEAdapter.prototype.scan = () => Promise.resolve(UNITS);

const { connect, write } = MockBLEAdapter.prototype;
MockBLEAdapter.prototype.connect = function connectAtRest(...args) {
  this.setRepPlan([]);
  return connect.apply(this, args);
};
MockBLEAdapter.prototype.write = function writeAndMove(data) {
  if (isSame(data, Workout.GO)) this.setRepPlan(Array(REPS).fill(QUICK_REP));
  if (isSame(data, Workout.STOP)) this.setRepPlan([]);
  return write.call(this, data);
};

const isSame = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
