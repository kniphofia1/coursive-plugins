// Independent implementation of the FSRS-6 equations and default weights.
// https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm#fsrs-6
export const defaults = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
  0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425,
  0.0912, 0.0658, 0.1542,
]);
export const day = 86400000;
const clamp = (value, low, high) => Math.min(high, Math.max(value, low));
const factor = w => 0.9 ** (-1 / w[20]) - 1;
const initialDifficulty = (g, w) => w[4] - Math.exp(w[5] * (g - 1)) + 1;
export function recall(days, s, w = defaults) {
  return (1 + factor(w) * days / s) ** -w[20];
}
export function interval(s, retention = 0.9, w = defaults) {
  if (!(retention > 0 && retention < 1)) throw RangeError('invalid retention');
  return s * (retention ** (-1 / w[20]) - 1) / factor(w);
}
export function fresh() {
  return { algorithm: 'fsrs', state: 'new', difficulty: 0, stability: 0, due_ms: 0, history: [] };
}

export function review(card, rating, now = Date.now(), retention = 0.9, w = defaults) {
  if (![1, 2, 3, 4].includes(rating) || card.algorithm !== 'fsrs' || !Number.isSafeInteger(now) ||
      now < 0 || now < card.history.at(-1)?.at_ms || w.length !== 21) throw RangeError('invalid review');
  let stability, difficulty;
  const { stability: s, difficulty: d } = card;
  if (card.state === 'new') {
    stability = w[rating - 1];
    difficulty = initialDifficulty(rating, w);
  } else {
    if (!(s > 0 && d >= 1 && d <= 10 && card.history.length)) throw RangeError('invalid memory state');
    const elapsed = Math.floor((now - card.history.at(-1).at_ms) / day);
    const change = -w[6] * (rating - 3) * (10 - d) / 9;
    difficulty = w[7] * initialDifficulty(4, w) + (1 - w[7]) * (d + change);
    const r = recall(elapsed, s, w);
    if (elapsed === 0) {
      const multiplier = Math.exp(w[17] * (rating - 3 + w[18])) * s ** -w[19];
      stability = s * (rating === 1 ? multiplier : Math.max(1, multiplier));
    } else if (rating === 1) {
      const lapse = w[11] * d ** -w[12] * ((s + 1) ** w[13] - 1) * Math.exp(w[14] * (1 - r));
      stability = Math.min(lapse, s / Math.exp(w[17] * w[18]));
    } else {
      const hard = rating === 2 ? w[15] : 1;
      const easy = rating === 4 ? w[16] : 1;
      stability = s * (1 + Math.exp(w[8]) * (11 - d) * s ** -w[9] * Math.expm1(w[10] * (1 - r)) * hard * easy);
    }
  }
  stability = clamp(stability, 0.001, 36500);
  difficulty = clamp(difficulty, 1, 10);
  const days = clamp(Math.round(interval(stability, retention, w)), 1, 36500);
  // Fixed learning steps are a queue policy. Mature cards use the interval
  // from the inverse forgetting curve. Failed reviews return in one minute.
  const step = rating === 1 || (rating === 2 && card.state !== 'review');
  const state = !step ? 'review' : ['new', 'learning'].includes(card.state) ? 'learning' : 'relearning';
  const due_ms = now + (step ? (rating === 1 ? 60000 : 600000) : days * day);
  if (!Number.isSafeInteger(due_ms) || !Number.isFinite(difficulty + stability)) throw RangeError('invalid interval');
  return { algorithm: 'fsrs', state, difficulty, stability, due_ms,
    history: [...card.history.slice(-4095), { at_ms: now, rating }] };
}
