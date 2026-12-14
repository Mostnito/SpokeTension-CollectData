const numberedLabels = (prefix, count) => Array.from(
  { length: count }, (_, index) => `${prefix}-${String(index + 1).padStart(2, '0')}`,
);
const FRONT_LABELS = Object.freeze([...numberedLabels('FL', 10), ...numberedLabels('FR', 10)]);
const REAR_LABELS = Object.freeze([...numberedLabels('BL', 16), ...numberedLabels('BR', 16)]);

function labelsForWheel(wheel) {
  if (wheel === 'front') return FRONT_LABELS;
  if (wheel === 'rear') return REAR_LABELS;
  return [];
}

export function getSpokeLabels(wheel) {
  return labelsForWheel(wheel).slice();
}

export function isSpokeLabelForWheel(label, wheel) {
  return typeof label === 'string' && labelsForWheel(wheel).includes(label);
}
