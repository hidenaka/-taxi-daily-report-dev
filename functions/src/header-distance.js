// Select the daily distance row without tying a report to a vehicle or radio number.
const normalized = text => String(text ?? '').normalize('NFKC').replace(/\s+/gu, '');
const centerX = box => (box.bbox[0] + box.bbox[2]) / 2;
const centerY = box => (box.bbox[1] + box.bbox[3]) / 2;
const height = box => box.bbox[3] - box.bbox[1];
const width = box => box.bbox[2] - box.bbox[0];

function integer(text) {
  const value = normalized(text).replace(/,/g, '').replace(/−/g, '-');
  if (!/^-?\d+$/u.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function sameRow(a, b) {
  return Math.abs(centerY(a) - centerY(b)) <= Math.max(height(a), height(b)) * 0.65;
}

function columnValues(boxes, label) {
  const maxDx = Math.max(width(label) * 0.85, height(label) * 2.5);
  return boxes.filter(box => integer(box.text) !== null &&
    centerY(box) > label.bbox[3] &&
    centerY(box) < label.bbox[3] + height(label) * 6 &&
    Math.abs(centerX(box) - centerX(label)) < maxDx);
}

function valueAtRow(values, row) {
  if (!row) return null;
  const numbers = new Set(values.filter(box => sameRow(box, row)).map(box => integer(box.text)));
  return numbers.size === 1 ? [...numbers][0] : null;
}

function fareBeside(boxes, label) {
  const values = boxes.filter(box => box.bbox[0] >= label.bbox[2] &&
    box.bbox[0] - label.bbox[2] < width(label) * 5 && sameRow(box, label) &&
    integer(box.text) !== null).sort((a, b) => a.bbox[0] - b.bbox[0]);
  return values.length ? integer(values[0].text) : null;
}

/**
 * Read the printed daily 走行KM. Multirow reports are disambiguated by matching
 * the table's 今回/差引 fare against the separate daily fare summary on the right.
 * Return null when the correct row cannot be established; never subtract counters.
 */
export function readTotalKm(boxes, kmLabel) {
  const valid = box => box && Array.isArray(box.bbox) && box.bbox.length === 4 &&
    box.bbox.every(Number.isFinite) && width(box) > 0 && height(box) > 0;
  if (!Array.isArray(boxes) || !valid(kmLabel)) return null;
  const usable = boxes.filter(valid);
  const distances = columnValues(usable, kmLabel);
  const rowLabels = usable.filter(box => ['今回', '前回', '差引'].includes(normalized(box.text)) &&
    box.bbox[2] < kmLabel.bbox[0] && centerY(box) > kmLabel.bbox[3] &&
    centerY(box) < kmLabel.bbox[3] + height(kmLabel) * 6);

  // Preserve old single-value OCR results, but do not mistake an unlabeled
  // multirow counter for a daily distance when the row names were unreadable.
  if (!rowLabels.length && distances.length === 1) {
    const value = integer(distances[0].text);
    return value >= 0 ? value : null;
  }

  const fares = usable.filter(box => normalized(box.text) === '運賃' &&
    box.bbox[0] > kmLabel.bbox[2] && sameRow(box, kmLabel))
    .sort((a, b) => a.bbox[0] - b.bbox[0]);
  if (fares.length < 2) return null;
  const tableFare = fares[0];
  const dailyFares = new Set(fares.slice(1).map(label => fareBeside(usable, label))
    .filter(value => value !== null && value >= 0));
  if (dailyFares.size !== 1) return null;
  const dailyFare = [...dailyFares][0];
  const fareValues = columnValues(usable, tableFare);
  const selectedDistances = [];
  for (const name of ['今回', '差引']) {
    const rows = rowLabels.filter(box => normalized(box.text) === name);
    if (rows.length !== 1) continue;
    const fare = valueAtRow(fareValues, rows[0]);
    // The supplied cumulative report differs by 190 yen; allow a small
    // accounting/rounding difference, but leave unmatched/ambiguous rows unknown.
    if (fare === null || fare < 0 || Math.abs(fare - dailyFare) > Math.max(1, dailyFare * 0.01)) continue;
    const distance = valueAtRow(distances, rows[0]);
    if (distance === null || distance < 0) return null;
    selectedDistances.push(distance);
  }
  const unique = new Set(selectedDistances);
  return unique.size === 1 ? [...unique][0] : null;
}
