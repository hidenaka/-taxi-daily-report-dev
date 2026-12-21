// Select the daily distance row without tying a report to a vehicle or radio number.
const normalized = text => String(text ?? '').normalize('NFKC').replace(/\s+/gu, '');
const centerX = box => (box.bbox[0] + box.bbox[2]) / 2;
const centerY = box => (box.bbox[1] + box.bbox[3]) / 2;
const height = box => box.bbox[3] - box.bbox[1];
const width = box => box.bbox[2] - box.bbox[0];
// PP-OCR sometimes reads the 賃 in 運賃 as 貨. The fare amounts must still agree.
const isFareLabel = box => /^運[賃貨]$/u.test(normalized(box.text));

function integer(text) {
  const value = normalized(text).replace(/,/g, '').replace(/−/g, '-');
  if (!/^-?\d+$/u.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function sameRow(a, b) {
  return Math.abs(centerY(a) - centerY(b)) <= Math.max(height(a), height(b)) * 0.65;
}

// Project the printed rows onto the 走行KM vertical axis. Estimate tilt only
// from headings, never from the numbers we need to distinguish. The second
// 指数 table and the summary 運賃 must not be used as anchors.
function levelRows(boxes, kmLabel) {
  const x = centerX(kmLabel);
  const y = centerY(kmLabel);
  const w = width(kmLabel);
  const left = boxes.filter(b => normalized(b.text) === '指数' &&
    x - centerX(b) > 4 * w && x - centerX(b) < 12 * w);
  const right = boxes.filter(b => isFareLabel(b) &&
    centerX(b) - x > 1.5 * w && centerX(b) - x < 5 * w);
  const slopes = [];
  for (const a of left) {
    for (const b of right) {
      // Anchor the distance column itself. Small OCR offsets in the fare
      // heading must not shift the row boundary across a distance digit.
      const slope = (y - centerY(a)) / (x - centerX(a));
      const projectedFareY = y + slope * (centerX(b) - x);
      if (Math.abs(slope) <= 0.08 && Math.abs(projectedFareY - centerY(b)) <= height(kmLabel) * 0.35) {
        slopes.push(slope);
      }
    }
  }
  if (slopes.length !== 1) return boxes;
  return boxes.map(box => {
    const dy = slopes[0] * (centerX(box) - x);
    const [l, t, r, b] = box.bbox;
    return { ...box, bbox: [l, t - dy, r, b - dy] };
  });
}

function columnValues(boxes, label) {
  const maxDx = Math.max(width(label) * 0.85, height(label) * 2.5);
  return boxes.filter(box => integer(box.text) !== null &&
    centerY(box) > label.bbox[3] &&
    centerY(box) < label.bbox[3] + height(label) * 6 &&
    Math.abs(centerX(box) - centerX(label)) < maxDx);
}

function valueAtRow(values, row, rows) {
  if (!row) return null;
  const index = rows.indexOf(row);
  const top = index > 0 ? (centerY(rows[index-1]) + centerY(row)) / 2 : -Infinity;
  const bottom = index < rows.length-1 ? (centerY(row) + centerY(rows[index+1])) / 2 : Infinity;
  const numbers = new Set(values.filter(box => {
    const distance = Math.abs(centerY(box) - centerY(row));
    // The entire OCR box must stay inside this row's midpoint boundaries.
    // Its center alone can move toward the wrong row when the box is too tall.
    return box.bbox[1] >= top && box.bbox[3] <= bottom &&
      distance <= Math.min(height(box), height(row)) * 0.65 &&
      rows.every(other => other === row || distance < Math.abs(centerY(box) - centerY(other)));
  }).map(box => integer(box.text)));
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
  const usable = levelRows(boxes.filter(valid), kmLabel);
  const distances = columnValues(usable, kmLabel);
  const rowLabels = usable.filter(box => ['今回', '前回', '差引'].includes(normalized(box.text)) &&
    box.bbox[2] < kmLabel.bbox[0] && centerY(box) > kmLabel.bbox[3] &&
    centerY(box) < kmLabel.bbox[3] + height(kmLabel) * 6);

  // A lone number could be the previous reading with other cells missed by OCR.
  // Require all three row names in their printed order before using any value.
  const namedRows = ['今回', '前回', '差引'].map(name =>
    rowLabels.filter(box => normalized(box.text) === name));
  if (namedRows.some(rows => rows.length !== 1)) return null;
  const rows = namedRows.map(matches => matches[0]);
  if (!(centerY(rows[0]) < centerY(rows[1]) && centerY(rows[1]) < centerY(rows[2]))) return null;

  const fares = usable.filter(box => isFareLabel(box) &&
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
  for (const index of [0, 2]) { // 今回 or 差引 only. Never 前回 (index 1).
    const row = rows[index];
    const fare = valueAtRow(fareValues, row, rows);
    // The supplied cumulative report differs by 190 yen; allow a small
    // accounting/rounding difference, but leave unmatched/ambiguous rows unknown.
    if (fare === null || fare < 0 || Math.abs(fare - dailyFare) > Math.max(1, dailyFare * 0.01)) continue;
    const distance = valueAtRow(distances, row, rows);
    if (distance === null || distance < 0) return null;
    selectedDistances.push(distance);
  }
  const unique = new Set(selectedDistances);
  return unique.size === 1 ? [...unique][0] : null;
}
