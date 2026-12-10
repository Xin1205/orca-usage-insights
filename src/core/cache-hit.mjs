// 提示快取命中率（繁中版新增）。純計算，不碰檔案。
// 命中率＝快取讀取 ÷（未快取輸入＋快取讀取＋快取寫入）。寫入代表這段沒命中、要重新付錢寫進快取，所以算在分母。
// Claude：input_tokens、cache_read_input_tokens、cache_creation_input_tokens。
// Codex：cached_input_tokens 算讀取，input_tokens 本身已含快取，所以未快取輸入＝input_tokens − cached_input_tokens，沒有寫入。

const n = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/** { input, read, write } → 0～1，沒有任何輸入時回 null。 */
export function hitRate(cache) {
  const read = n(cache?.read);
  const denom = n(cache?.input) + read + n(cache?.write);
  return denom > 0 ? read / denom : null;
}

/** 報表的 daily（最後一筆是今天）→ 今天與整段期間（7 天報表就是最近 7 天）的命中率。 */
export function cacheHitSummary(daily) {
  const days = Array.isArray(daily) ? daily : [];
  const pick = (d) => ({ input: n(d?.input), read: n(d?.cacheRead), write: n(d?.cacheWrite) });
  const today = pick(days[days.length - 1]);
  const all = days.map(pick).reduce((a, b) => ({ input: a.input + b.input, read: a.read + b.read, write: a.write + b.write }), { input: 0, read: 0, write: 0 });
  return { today: hitRate(today), week: hitRate(all), days: days.length };
}
