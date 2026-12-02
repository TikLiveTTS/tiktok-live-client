'use strict';

// Estadistica de intervalos en memoria constante: no se guarda ningun frame.
function createIntervalStats() {
  let count = 0;
  let last = null;
  let min = null;
  let max = null;
  let sum = 0;
  const seconds = (ms) => Math.round(ms / 100) / 10;
  return {
    mark(now) {
      if (last !== null) {
        const gap = now - last;
        min = min === null ? gap : Math.min(min, gap);
        max = max === null ? gap : Math.max(max, gap);
        sum += gap;
      }
      last = now;
      count += 1;
    },
    get count() { return count; },
    get last() { return last; },
    /** "n=12 min=9.9 med=10 max=10.2" (segundos; med = media). */
    summary() {
      if (count < 2) return `n=${count}`;
      return `n=${count} min=${seconds(min)} med=${seconds(sum / (count - 1))} max=${seconds(max)}`;
    },
  };
}

module.exports = { createIntervalStats };
