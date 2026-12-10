// 新台幣顯示（繁中版新增）。費用都是用 API 牌價（美元）估的，這裡只負責換算成新台幣給人看。
// 預設匯率：臺灣銀行牌告匯率，美金「即期賣出」33.1，掛牌時間 2026/12/10 13:14（https://rate.bot.com.tw/xrt）。
// 匯率可在外掛設定「美金兌新台幣匯率」改。
export const DEFAULT_TWD_RATE = 33.1;
export const DEFAULT_TWD_RATE_DATE = '2026/12/10';

let twdRate = DEFAULT_TWD_RATE;

export function parseTwdRate(value) {
  const n = Number(String(value ?? '').trim().replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 1000 ? n : DEFAULT_TWD_RATE;
}

export function setTwdRate(value) {
  twdRate = parseTwdRate(value);
  return twdRate;
}

export function getTwdRate() {
  return twdRate;
}

/** 美元金額 → 「NT$1,234」。est 前面加 ≈，plus 後面加 +；量不到時是「—」。 */
export function twd(usd, { est = false, plus = false } = {}) {
  if (usd === null || usd === undefined || !Number.isFinite(Number(usd))) return '—';
  const v = Number(usd) * twdRate;
  let text;
  if (v > 0 && v < 0.01) text = '<NT$0.01';
  else if (v >= 100 || v === 0) text = `NT$${Math.round(v).toLocaleString('en-US')}`;
  else text = `NT$${v.toFixed(v >= 10 ? 1 : 2)}`;
  return `${est ? '≈' : ''}${text}${plus ? '+' : ''}`;
}

/** 圖表座標軸用的短寫：NT$1.2k。 */
export function twdAxis(usd) {
  const v = (Number(usd) || 0) * twdRate;
  if (v >= 1_000_000) return `NT$${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 1_000) return `NT$${(v / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return `NT$${v >= 10 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')}`;
}
