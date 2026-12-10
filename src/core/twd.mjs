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

// 按「同步價格」時順便更新匯率（繁中版新增）。來源：fawazahmed0/exchange-api（CC0、免金鑰、每日更新的國際中間價），
// jsDelivr 抓不到時改用同一份資料的 Cloudflare 備援網址。中間價通常比臺銀即期賣出低約 0.2%。
export const FX_SOURCE_NAME = '國際中間價（fawazahmed0/exchange-api）';

/** 解析 usd.json：{ date: 'YYYY-MM-DD', usd: { twd: 33.03 } } → { rate, date }；不合理就丟錯。 */
export function parseFxReply(json) {
  const raw = Number(json?.usd?.twd);
  if (!Number.isFinite(raw) || raw < 10 || raw > 100) throw new Error('匯率資料裡沒有合理的新台幣匯率');
  const date = typeof json?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(json.date) ? json.date : null;
  return { rate: Math.round(raw * 100) / 100, date };
}
