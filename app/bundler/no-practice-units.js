// Stands in for runtime/practice-units.ts in a build with real units on. See real-units.js.

class PracticePair {
  constructor() {
    throw new Error('This build is for real units.');
  }
}

module.exports = { PracticePair };
