// 每秒輸出速度（繁中版新增，1.3.4）。概念參考 apple-ouyang 的 Live Usage 外掛，程式是自己寫的。
// 一輪＝從「送出請求」（api-request 紀錄；舊版沒有就用前一筆 user／tool_result 紀錄）到這則回覆最後一行寫入的時間，
// 這段時間內模型輸出了 usage.output_tokens 個 token。速度＝最近幾輪的輸出 token 總和 ÷ 這幾輪的秒數總和，
// 所以含等待第一個字的時間，是「實際體感」的速度，會比官方公布的純生成速度低一點。

export const SPEED_TURNS = 5; // 取最近幾輪平均
const KEEP_TURNS = 8; // 每個房最多記幾輪
const MAX_TURN_MS = 10 * 60_000; // 一輪超過 10 分鐘多半是中途卡住或時間錯亂，不算

export function createSpeedState() {
  return { start: null, turns: [] };
}

function ms(timestamp) {
  const value = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return Number.isFinite(value) ? value : null;
}

/** 送出請求或收到使用者／工具結果：下一則回覆從這裡開始算。 */
export function markStart(state, timestamp) {
  const at = ms(timestamp);
  if (at !== null) state.start = at;
}

/** 一行助理紀錄。同一則回覆會拆成好幾行（思考、文字、工具），用 message.id 併成一輪，結束時間取最後一行。 */
export function addAssistant(state, id, timestamp, outputTokens) {
  const at = ms(timestamp);
  const out = Number.isFinite(outputTokens) && outputTokens >= 0 ? outputTokens : 0;
  const last = state.turns[state.turns.length - 1];
  if (last && id && last.id === id) {
    if (at !== null && (last.end === null || at > last.end)) last.end = at;
    last.out = Math.max(last.out, out);
    return;
  }
  state.turns.push({ id: id || null, start: state.start, end: at, out });
  if (state.turns.length > KEEP_TURNS) state.turns.splice(0, state.turns.length - KEEP_TURNS);
}

/**
 * 最近 turns 輪的平均輸出速度（token／秒）。時間缺漏、為 0 或超過 10 分鐘、沒有輸出的輪略過。
 * 回傳 { tokensPerSecond, turns, tokens, seconds }，沒有可用的輪回 null。
 */
export function outputSpeed(state, { turns = SPEED_TURNS } = {}) {
  const usable = (state?.turns ?? []).filter((t) =>
    t.start !== null && t.end !== null && t.out > 0 && t.end > t.start && t.end - t.start <= MAX_TURN_MS);
  const recent = usable.slice(-turns);
  if (recent.length === 0) return null;
  const tokens = recent.reduce((sum, t) => sum + t.out, 0);
  const seconds = recent.reduce((sum, t) => sum + (t.end - t.start), 0) / 1000;
  return { tokensPerSecond: tokens / seconds, turns: recent.length, tokens, seconds };
}
