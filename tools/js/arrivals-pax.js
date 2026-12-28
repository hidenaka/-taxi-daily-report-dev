// 各社の発表対象期間だけ使う。日付は羽田の予定到着日(JST)、深夜の実到着日ではない。
// https://press.jal.co.jp/ja/items/uploads/7267dfd38b677a563e8875bf9fe9e5efd199dbef.pdf pp.2–3
// https://www.airdo.jp/corporate/release/2026/release-10759.html
// https://flyteam.jp/news/article/146964 (ANAは国内・国際の期間平均のみ)
const peak = {
  first: '2026-12-25', last: '2027-01-03',
  jal: [58.8,69.9,63.0,66.6,79.3,79.4,72.7,65.4,75.7,80.3],
  jalIntl: [76.0,76.7,74.3,73.1,74.7,78.0,71.8,72.7,82.3,85.2],
  airdo: [70.2,88.2,84.8,85.0,93.8,93.4,90.3,86.0,90.9,91.4],
  ana: 76.7, anaIntl: 82.0
};

// 羽田の共同運航表示 (HD44/NH4744 等)。データ配信側はANAの便名で収録。
export function operatingNumber(number) {
  return number?.replace(/^NH(47|38|24)(\d\d)$/, (_, group, digits) =>
    ({47:'HD',38:'7G',24:'6J'})[group] + Number(digits));
}

function booking(f, day) {
  if (!day || day < peak.first || day > peak.last) return null;
  const i = (Date.parse(day) - Date.parse(peak.first)) / 86400000;
  if (!Number.isInteger(i)) return null;
  const code = operatingNumber(f.flightNumber);
  if (/^HD\d+$/.test(code) && !f.isInternational && /^(CTS|AKJ|HKD|MMB|OBO|KUH)$/.test(f.from))
    return [peak.airdo[i], 'AIRDO 北海道発・日別'];
  if (/^JL\d+$/.test(code)) return f.isInternational
    ? [peak.jalIntl[i], 'JAL 日本着・日別'] : [peak.jal[i], 'JAL 国内上り・日別'];
  if (/^NH\d+$/.test(code)) return f.isInternational
    ? [peak.anaIntl, 'ANA 国際・期間平均'] : [peak.ana, 'ANA 国内・期間平均'];
  return null;
}

function setPassengers(f, n) {
  if (!Object.hasOwn(f, 'estimatedPaxModel')) {
    f.estimatedPaxModel = f.estimatedPax ?? null;
  }
  f.estimatedPax = n;
  // 配信元 taxi-estimator の時間帯・遅延・天候補正と40%上限を保持する。
  if (Number.isFinite(f.taxiBaseRate)) {
    const rate = f.taxiBaseRate * (f.taxiBoost ?? 1) * (f.taxiDelayBoost ?? 1) * (f.taxiLightningBoost ?? 1);
    f.estimatedTaxiPax = Math.round(n * Math.min(0.4, rate));
  }
}

export function applyPassengerEstimate(f, day, observed) {
  if (f.status === '欠航') return;
  const op = operatingNumber(f.flightNumber)?.match(/^(NH|JL|HD)\d+$/)?.[1];
  const route = Object.hasOwn(monthly2025, f.from) && !f.isInternational;
  const seats = f.isInternational
    ? (op === 'JL' && f.aircraftCode === '351' ? 239 : null)
    : (route ? domesticSeats[op]?.[f.aircraftCode] : null);
  if (Number.isInteger(seats)) f.seatCount = seats;
  if (observed) return setNoticePassengers(f, observed);
  if (f.paxSource === 'notice' || !(f.seatCount > 0)) return;
  const b = booking(f, day);
  if (!b?.[0]) {
    // 年報公開翌月から適用。季節運航の欠測月は配信値を保持。
    const rate = route && day >= '2026-07-01' && monthly2025[f.from][Number(day.slice(5,7))-1];
    if (rate > 0) {
      f.loadFactor = rate / 10000;
      f.loadFactorSource = 'route';
      f.paxSource = 'mlit2025';
    }
    if ((rate || seats) && f.loadFactor > 0) setPassengers(f, Math.round(f.seatCount * f.loadFactor));
    return;
  }
  f.bookingScope = b[1];
  f.paxSource = 'booking';
  f.loadFactorSource = 'booking';
  f.loadFactor = b[0] / 100;
  setPassengers(f, Math.round(f.seatCount * b[0] / 100));
}

export function setNoticePassengers(f, nf) {
  if (!Number.isInteger(nf.pax) || nf.pax <= 0 || f.status === '欠航') return;
  if (f.paxSource === 'notice' && f.paxApprox === false && nf.paxApprox !== false) return;
  setPassengers(f, nf.pax);
  f.paxSource = 'notice';
  f.paxApprox = nf.paxApprox !== false;
  f.loadFactorSource = 'notice';
  f.loadFactor = f.seatCount >= nf.pax ? nf.pax / f.seatCount : null;
}

// 既存の配信は「時刻」の約だけを構造化する。人数の「約」は同じ便の原文で見る。
// 原文が無い、または人数が一意に特定できないときも概算扱い。
export function passengerNotice(nf, notice) {
  if (typeof nf.paxApprox === 'boolean' || !nf.pax) return nf;
  const text = (notice.liveText || notice.flightNoticeText || '').normalize('NFKC').replace(/\s/g, '');
  const name = String(nf.name || '').normalize('NFKC').replace(/\s/g, '');
  const pos = text.indexOf(name);
  if (!name || pos < 0) return nf;
  const block = text.slice(pos + name.length, pos + name.length + 90)
    .split(/(?:ANA|JAL|SKY|ADO|SFJ|SNA|全日空|日本航空|エアドゥ|スカイマーク)\d|第\d乗り場|[●・]/)[0];
  const m = (name + block).match(/(約|およそ|概ね)?(\d+)(?:人|名)(程度|前後|ほど|程|くらい|位)?/);
  return { ...nf, paxApprox: !m || Number(m[2]) !== nf.pax || !!(m[1] || m[3]) };
}

// 運航会社別の国内仕様。国際仕様との混同を避ける。
const domesticSeats = {
  NH: {'78K':429, '78P':335, '78G':375, '722':392},
  JL: {'788':291, '73H':165},
  HD: {'763':288, '73D':144}
};

// MLIT 航空輸送統計年報 2025 第3表。月別は往復合計、単位は万分率。
const monthly2025 = {
  AKJ: [7926, 9019, 8168, 5979, 8133, 7956, 8369, 8689, 8452, 8547, 8088, 7198],
  AOJ: [5952, 6704, 6582, 6764, 7892, 8086, 7398, 8581, 8267, 8329, 8316, 6937],
  ASJ: [7521, 9071, 9091, 8688, 7828, 7186, 8655, 8533, 8201, 8413, 8378, 7071],
  AXT: [6059, 6233, 7206, 6556, 7481, 7542, 8003, 8619, 8102, 8542, 8508, 7331],
  CTS: [8038, 9256, 8514, 6823, 8311, 8688, 8601, 9079, 9065, 8887, 8701, 8350],
  FUK: [7344, 8423, 8195, 7445, 7706, 7737, 7783, 8383, 8165, 8605, 8781, 8356],
  GAJ: [7401, 8209, 8602, 7587, 7894, 8643, 9087, 8849, 8235, 8159, 8042, 7197],
  HAC: [4996, 5081, 6426, 5843, 6071, 5037, 7104, 8359, 6823, 4909, 5287, 5694],
  HIJ: [6691, 7094, 7178, 6891, 7407, 7376, 7206, 8397, 7939, 8219, 8392, 7683],
  HKD: [7929, 8702, 8983, 7486, 8535, 8210, 8407, 9089, 9000, 8925, 8304, 7633],
  HSG: [6926, 7255, 7570, 6581, 7051, 6852, 6655, 7779, 7101, 7693, 8289, 7527],
  ISG: [7920, 8805, 9115, 8536, 8296, 8515, 9016, 9175, 9022, 9200, 8512, 7780],
  ITM: [7639, 8176, 8089, 8227, 8415, 8570, 8410, 8824, 8965, 8622, 8662, 8476],
  IWJ: [4884, 5087, 6373, 5074, 5967, 5614, 5657, 8128, 7197, 7045, 7305, 6864],
  IWK: [6549, 6844, 7372, 6599, 7376, 6865, 6975, 8527, 7679, 7916, 8425, 7733],
  IZO: [6643, 7331, 8115, 7159, 7946, 7646, 7700, 8999, 7973, 8598, 9043, 7508],
  KCZ: [7150, 8113, 8072, 6875, 7616, 7310, 7352, 8842, 8271, 8697, 9260, 7601],
  KIX: [6911, 7412, 7508, 7692, 7766, 7653, 7479, 8187, 8146, 8239, 8286, 7799],
  KKJ: [6578, 7261, 7249, 6379, 6841, 7020, 7631, 7940, 7089, 7742, 8225, 7618],
  KMI: [6785, 8122, 7882, 6510, 7113, 6561, 7203, 8371, 7386, 8093, 8539, 7965],
  KMJ: [6905, 7693, 7806, 7003, 7574, 7116, 7692, 8672, 8177, 8250, 8643, 7716],
  KMQ: [6328, 6641, 7125, 6529, 7273, 7193, 6777, 8016, 7662, 8101, 8851, 7798],
  KOJ: [7080, 8177, 8377, 6895, 7206, 6965, 7197, 8522, 7765, 8221, 8487, 7560],
  KUH: [7578, 8772, 8069, 6528, 8120, 8414, 8487, 9051, 8725, 8771, 7866, 6721],
  MBE: [6245, 7721, 6145, 4035, 5699, 5495, 5959, 8035, 7224, 6623, 5896, 6050],
  MMB: [7854, 8507, 8629, 6474, 8303, 8790, 8758, 8873, 8519, 8794, 8091, 6999],
  MMY: [7201, 8783, 8946, 8739, 8507, 8696, 9263, 9594, 9585, 9605, 8727, 7628],
  MSJ: [6712, 6949, 7314, 7016, 7726, 7837, 8099, 8539, 8343, 7867, 7708, 6622],
  MYJ: [6707, 7942, 7807, 7133, 7548, 7103, 7162, 8630, 7976, 8464, 8812, 7675],
  NGO: [6802, 7491, 7793, 6802, 6945, 7373, 7188, 7842, 7622, 7458, 7665, 7612],
  NGS: [6901, 7984, 8342, 6926, 7281, 6896, 7019, 8412, 7256, 8239, 8428, 7826],
  NTQ: [3506, 3002, 4853, 4084, 5138, 5118, 5112, 6691, 5815, 5742, 6100, 5228],
  OBO: [7964, 9084, 8487, 6684, 8005, 8479, 8176, 8602, 8848, 8891, 7570, 7136],
  OIT: [6935, 7917, 7818, 6814, 7036, 6814, 6800, 8150, 7365, 7917, 8647, 7810],
  OKA: [7918, 8959, 8991, 7880, 7424, 7607, 8816, 9540, 9083, 9353, 8966, 8250],
  OKJ: [6666, 7493, 7714, 6629, 7118, 7331, 7148, 7978, 7267, 8109, 8719, 7731],
  ONJ: [4705, 4410, 5262, 5142, 6332, 5612, 5889, 7500, 6247, 6937, 6176, 5000],
  SHB: [6242, 7473, 6279, 5121, 7270, 7576, 7814, 9079, 8120, 8236, 6909, 5828],
  SHI: [7500, 8690, 8711, 8067, 7993, 8453, 8054, 8706, 8910, 8977, 8084, 7317],
  SHM: [5814, 7010, 7478, 6821, 8368, 6779, 6112, 8057, 6543, 6724, 7165, 5720],
  SYO: [5484, 5609, 6446, 5450, 6682, 7809, 7615, 8202, 7694, 7346, 7502, 6122],
  TAK: [6736, 7675, 7928, 6894, 7599, 7653, 7752, 8750, 8252, 8530, 8679, 7594],
  TKS: [6303, 7221, 7551, 6948, 7525, 7014, 7885, 8639, 7724, 8259, 8502, 7729],
  TOY: [5464, 5477, 6635, 6795, 6923, 6966, 6810, 7847, 7373, 7475, 7992, 7229],
  TTJ: [5487, 5911, 7335, 6534, 7304, 6713, 6757, 8112, 7751, 7689, 8333, 6828],
  UBJ: [6862, 7377, 7928, 7052, 7241, 7404, 7652, 8817, 7979, 8003, 8873, 8192],
  UEO: [0, 0, 0, 0, 0, 0, 7032, 7679, 0, 0, 0, 0],
  UKB: [7400, 8206, 8205, 7662, 7871, 7752, 7687, 8290, 8155, 8120, 8546, 8336],
  WKJ: [4502, 4385, 5296, 4690, 7689, 7899, 8181, 8427, 8014, 7688, 6390, 5232],
  YGJ: [5549, 6033, 7255, 6149, 7188, 6956, 7172, 8503, 7100, 8397, 8798, 7430],
};
