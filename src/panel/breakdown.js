// Breakdown view, Sync dialog and price line: HTML builders from the worker's replies. No DOM
// access and no dollar math beyond formatting; panel.js owns events and requests.
import { esc, sparkline, PROVIDER_LABELS } from './charts.mjs'
import { twd, getTwdRate } from '../core/twd.mjs'

export const BUCKET_INFO = {
  startup: { label: '工作階段開場', tip: '在你第一則訊息之前載入的系統提示詞、工具定義和記憶檔。', color: 'var(--s4)' },
  tools: { label: '工具結果', tip: '讀檔、指令輸出和其他工具結果；只要留在上下文裡，每個回合都會再付一次錢。', color: 'var(--s1)' },
  messages: { label: '你的訊息', tip: '你打的字，留在上下文裡。', color: 'var(--s3)' },
  injected: { label: '注入的內容', tip: '工具自動加進對話的提醒、附件和 hook 輸出。', color: 'var(--s5)' },
  replies: { label: '先前的回覆', tip: '模型自己之前的回答，每個回合都會再讀一次。', color: 'var(--q4)' },
  compaction: { label: '壓縮摘要', tip: '長對話被壓縮時寫下的摘要。', color: 'var(--s7)' },
  rebuilds: { label: '快取重建', tip: '快取過期、換模型或壓縮之後，上下文重新寫進快取的部分。', color: 'var(--s2)' },
  output: { label: '輸出', tip: '模型寫出的 token：回答、工具呼叫和思考。', color: 'var(--s6)' },
  unattributed: { label: '無法歸類', tip: '對話紀錄解釋不了的上下文成長。', color: 'var(--muted-fg)' },
}

export const REASON_INFO = {
  ssh: { label: '在 SSH 主機上', next: '細目只讀這台電腦的對話紀錄；SSH 的用量仍算在總計裡。' },
  opencode: { label: 'OpenCode 工作階段', next: '細目只讀 Claude Code 和 Codex 的對話紀錄；OpenCode 的用量仍算在總計裡。' },
  zstd: { label: '壓縮過的 Codex 檔案', next: '這個 Orca 內建的 Node.js 讀不了 .zst 檔，更新 Orca 就能解決。' },
  'too-large': { label: '檔案太大', next: '超過 64 MB 的壓縮對話紀錄會跳過。' },
  parse: { label: '讀不到的檔案', next: '哪些檔案失敗，請看上方「這台電腦」的狀態。' },
  unmatched: { label: '沒有對話細節', next: '對話紀錄已刪除或被截短的用量：算得出總數，但拆不出細目。' },
  unpriced: { label: '沒有價格的模型', next: '可以在 price-overrides.json 補上價格（說明見 README）。' },
}

export const FINDING_INFO = {
  'large-results': { title: '大型工具結果留在上下文', what: '這個目標的輸出一直留在上下文裡，之後的回合都要再付錢。' },
  'repeat-reads': { title: '同一個檔案重複讀取', what: '這個檔案沒有修改就又被讀了一次。' },
  'cache-expired': { title: '休息後快取過期', what: '停頓超過快取有效時間，整段上下文又重新寫進快取。' },
}

const SYNC_STATUS = {
  agree: '兩邊一致',
  disagree: '來源不一致',
  single: '只有一個來源',
  flagged: '請確認',
  new: '新模型',
  removed: '來源都沒列',
  overridden: '已在你的自訂價格檔設定',
}
const FIELD_LABELS = {
  input: '輸入',
  output: '輸出',
  cacheRead: '快取讀取',
  'cacheWrite.5m': '快取寫入（5 分鐘）',
  'cacheWrite.1h': '快取寫入（1 小時）',
  'cacheWrite.default': '快取寫入',
}
function fieldLabel(field) {
  const whole = /^tier\.(\d+)$/.exec(field)
  if (whole) return `提示詞超過 ${Number(whole[1]) / 1000}k 的費率`
  const tier = /^tier\.(\d+)\.(.+)$/.exec(field)
  if (!tier) return FIELD_LABELS[field] || field
  return `${FIELD_LABELS[tier[2]] || tier[2]}（提示詞超過 ${Number(tier[1]) / 1000}k）`
}

// Dollars: ≈ when estimated, + when some usage is unpriced, — when the value can't be measured.
// 繁中版：金額一律換成新台幣顯示（匯率見 src/core/twd.mjs）。
export function usd(n, { est = false, plus = false } = {}) {
  return twd(n, { est, plus })
}

function share(x) {
  const v = (Number(x) || 0) * 100
  return v > 0 && v < 0.1 ? '<0.1%' : `${v.toFixed(1)}%`
}

function tipAttr(title, rows) {
  return `data-tip="${esc(JSON.stringify({ title, rows }))}"`
}

export function headline(view) {
  const t = view.totals
  const unpriced = (t.unpricedModels || []).length > 0
  const rest = t.usageUsd - t.analysedUsd
  const buckets = view.buckets || []
  const bar = buckets.length
    ? `<div class="stack" role="img" aria-label="各類花費">${buckets
        .map((b) => {
          const info = BUCKET_INFO[b.key] || { label: b.key, tip: '', color: 'var(--muted-fg)' }
          return `<span style="flex-grow:${Math.max(b.share, 0.004)};background:${info.color}" ${tipAttr(info.label, [['費用', usd(b.usd, { est: b.est })], ['占比', share(b.share)], ['', info.tip]])}></span>`
        })
        .join('')}</div>`
    : ''
  const list = buckets
    .map((b) => {
      const info = BUCKET_INFO[b.key] || { label: b.key, tip: '', color: 'var(--muted-fg)' }
      return `<li title="${esc(info.tip)}"><span class="sw" style="background:${info.color}"></span><span class="name">${esc(info.label)}</span><span class="amt">${esc(usd(b.usd, { est: b.est }))}</span><span class="pct">${esc(share(b.share))}</span></li>`
    })
    .join('')
  const sub = rest > 0.005
    ? `已拆分 ${usd(t.analysedUsd)} · 未分析 ${usd(rest)}（見下方）`
    : '全部都已拆分'
  return `<div class="bd-head"><div><span class="label">花費</span><strong class="bd-total">${esc(usd(t.usageUsd, { plus: unpriced }))}</strong><p class="muted">${esc(sub)}</p></div></div>${bar}<ul class="bucket-list">${list}</ul>`
}

const OWN_TARGETS = {
  startup: '工作階段開場',
  replies: '先前的回覆',
  output: '輸出',
  unattributed: '無法歸類',
  other: '（其他）',
  'rebuild:idle': '休息後重建快取',
  'rebuild:model': '換模型後重建快取',
  'rebuild:compaction': '壓縮後重建快取',
  'rebuild:other': '其他快取重寫',
}

export function tree(view) {
  const path = view.path || []
  const crumbs = [`<button class="crumb" data-depth="0"${path.length === 0 ? ' aria-current="page"' : ''}>所有專案</button>`]
  path.forEach((key, i) => {
    const label = i === 0 ? lastSegment(key) : key
    crumbs.push(`<span class="sep" aria-hidden="true">›</span><button class="crumb" data-depth="${i + 1}"${i === path.length - 1 ? ' aria-current="page"' : ''} title="${esc(key)}">${esc(label)}</button>`)
  })
  const nodes = view.nodes || []
  const top = Math.max(0, ...nodes.map((n) => n.usd))
  const rows = nodes
    .map((n) => {
      const width = top > 0 ? Math.max(1.5, (n.usd / top) * 100) : 0
      const label = n.kind === 'bucket' ? OWN_TARGETS[n.key] ?? n.label : targetLabel(n.label || n.key)
      const name = `<span class="nm"><span class="txt">${esc(label)}</span>${n.kind === 'folder' || n.kind === 'group' || n.kind === 'project' ? '' : `<small>${esc(kindLabel(n.kind))}</small>`}</span><span class="share-line" style="width:${width.toFixed(1)}%"></span>`
      const cells = `<span class="amt">${esc(usd(n.usd, { est: n.est }))}</span><span class="pct">${esc(share(n.share))}</span>`
      return n.children
        ? `<li><button class="node" data-key="${esc(n.key)}" title="${esc(n.key)}"><span class="cell-name">${name}</span>${cells}<span class="chev" aria-hidden="true">›</span></button></li>`
        : `<li><div class="node leaf" title="${esc(n.key)}"><span class="cell-name">${name}</span>${cells}<span class="chev" aria-hidden="true"></span></div></li>`
    })
    .join('')
  const more = view.more ? `<li class="more muted">+ 還有 ${view.more.count} 項 · ${esc(usd(view.more.usd))}</li>` : ''
  const empty = nodes.length ? '' : '<li class="muted empty">這段期間這裡沒有可分析的內容。</li>'
  return { crumbs: crumbs.join(''), rows: `<ul class="nodes">${rows}${more}${empty}</ul>` }
}

function kindLabel(kind) {
  return { file: '檔案', command: '指令', agent: '子代理', web: '網頁', mcp: 'MCP', tool: '工具', messages: '訊息', injected: '注入', summary: '摘要', bucket: '' }[kind] ?? ''
}

// Worker target labels stay English in caches and tests; only the panel shows them in Traditional Chinese.
const TARGET_WORDS = { '(temp files)': '（暫存檔）', '(web search)': '（網頁搜尋）', '(unknown)': '（不明）', '(unnamed)': '（未命名）', messages: '你的訊息', injected: '注入的內容', 'compaction summary': '壓縮摘要' }
function targetLabel(label) {
  const text = String(label)
  if (TARGET_WORDS[text]) return TARGET_WORDS[text]
  if (text.startsWith('agent: ')) return `子代理：${TARGET_WORDS[text.slice(7)] ?? text.slice(7)}`
  if (text.startsWith('attachment: ')) return `附件：${text.slice(12)}`
  return text
}

function lastSegment(path) {
  const parts = String(path).split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] || String(path)
}

// They overlap, so no total is shown.
export function findings(view) {
  const list = view.findings || []
  if (!list.length) return `<p class="muted empty">這段期間沒有超過 1 美元（約 ${esc(twd(1))}）的模式。</p>`
  return list
    .map((f) => {
      const info = FINDING_INFO[f.kind] || { title: f.kind, what: '' }
      const where = f.kind === 'cache-expired' ? lastSegment(f.where.project) : `${targetLabel(f.where.label)} · ${lastSegment(f.where.project)}`
      const spark = (f.daily || []).length > 1 ? `<span class="spark-wrap" aria-hidden="true">${sparkline(f.daily.map((d) => d[1]), { width: 80, height: 22 })}</span>` : ''
      const facts = [`${f.facts?.sessions ?? 0} 個工作階段`, f.lastSeen ? `最近一次 ${f.lastSeen}` : ''].filter(Boolean).join(' · ')
      return `<article class="finding"><header><span class="tag">${esc(PROVIDER_LABELS[f.harness] ?? f.harness ?? '不明')}</span><h3>${esc(info.title)}</h3></header>
<p class="where" title="${esc(f.where.key)}">${esc(where)}</p>
<div class="fig"><div><span class="label">這個模式的費用</span><strong>${esc(usd(f.usd, { est: f.est }))}</strong></div>${spark}</div>
<p class="muted">${esc(info.what)}${esc(facts)}。</p>
<footer><button class="btn" data-explain="${esc(f.id)}">解釋原因…</button></footer></article>`
    })
    .join('')
}

export function notAnalysed(view) {
  const rows = view.totals.notAnalysed || []
  if (!rows.length) return ''
  const models = (view.totals.unpricedModels || []).map((m) => m.model).filter(Boolean)
  const items = rows
    .map((r) => {
      const info = REASON_INFO[r.reason] || { label: r.reason, next: '' }
      const extra = r.reason === 'unpriced' && models.length ? `模型：${models.slice(0, 6).join('、')}${models.length > 6 ? '…' : ''}。` : ''
      return `<li><div class="row"><span class="name">${esc(info.label)}</span><span class="amt">${esc(usd(r.usd))}</span><span class="pct muted">${r.turns.toLocaleString()} 回合</span></div><p class="muted">${esc(info.next + extra)}</p></li>`
    })
    .join('')
  return `<header><h2>未分析</h2></header><ul class="reasons">${items}</ul>`
}

export function legend(view) {
  const h = view.health || {}
  const parts = [`≈ 估算拆分（占已分析費用 ${share(h.splitShare)}）`, '+ 部分模型沒有價格', '— 無法計算']
  if (h.dedupeUsd > 0.005) parts.push(`已排除接續對話重複的歷史 ${usd(h.dedupeUsd)}`)
  if (h.explainUsd > 0.005) parts.push(`「解釋原因」對話花的 ${usd(h.explainUsd)} 不列入模式`)
  return parts.join(' · ')
}

export function priceLine(status) {
  if (!status) return ''
  const from = status.overlay
    ? `價格：${String(status.overlay.appliedAt || '').slice(0, 10)} 同步${status.overlay.sources?.length ? `自 ${status.overlay.sources.join(' + ')}` : ''}`
    : `價格：內建 ${status.asOf || ''}`
  const o = status.overrides
  const own = o ? ` · <span title="${esc(o.file)}">+ 你的自訂價格（${o.models} 個模型${o.aliases ? `、${o.aliases} 個別名` : ''}）</span>` : ''
  const problems = o?.problems?.length ? `<p class="warn">自訂價格檔：${esc(o.problems.slice(0, 3).join('; '))}${o.problems.length > 3 ? '…' : ''}</p>` : ''
  const actions = [
    '<button class="link-btn" data-price="sync">同步價格…</button>',
    status.canUndo ? '<button class="link-btn" data-price="undo">復原</button>' : '',
    status.overlay ? '<button class="link-btn" data-price="reset">重設為內建價格</button>' : '',
  ].join('')
  const rate = ` · 匯率 1 美元＝${esc(String(getTwdRate()))} 新台幣（按同步會一起更新）`
  return `<span class="muted">${esc(from)}${own}${rate}</span>${actions}${problems}`
}

// A row whose sources give exactly the price in use changes nothing, so it is counted, not listed.
export function changedSyncRows(rows = []) {
  return rows.filter((r) => {
    const values = [r.litellm, r.modelsdev].filter((v) => v !== null && v !== undefined)
    return r.status === 'removed' || r.current === null || r.current === undefined || values.some((v) => Math.abs(v - r.current) > 1e-9)
  })
}

// 同步時順便抓的匯率結果（繁中版新增）。
export function fxLine(fx) {
  if (!fx) return ''
  if (fx.ok) return `<li class="ok">匯率：已更新為 1 美元＝${esc(String(fx.rate))} 新台幣（${esc(fx.source || '國際中間價')}${fx.date ? `，${esc(fx.date)}` : ''}）</li>`
  return `<li class="bad">匯率：這次沒抓到，沿用 ${esc(String(fx.rate))}（${esc(fx.error || '失敗')}）</li>`
}

export function syncBody(result) {
  const sources = (result.sources || [])
    .map((s) => `<li class="${s.ok ? 'ok' : 'bad'}">${esc(s.name === 'litellm' ? 'LiteLLM' : s.name)}: ${s.ok ? `你用的模型有 ${s.rows} 筆價格` : esc(s.error || '失敗')}</li>`)
    .join('') + fxLine(result.fx)
  const all = result.rows || []
  const rows = changedSyncRows(all)
  const same = all.length - rows.length
  const impact = result.impact
    ? `<p class="impact">最近 30 天：現在 <strong>${esc(usd(result.impact.beforeUsd))}</strong> → 套用預設勾選的變更後 <strong>${esc(usd(result.impact.afterUsd))}</strong>。</p>`
    : ''
  const fmt = (v) => (v === null || v === undefined ? '—' : `US$${Number(v)}`)
  // The price a ticked row applies (LiteLLM's, else models.dev's); the other source's follows when it differs.
  const proposed = (r) => {
    if (r.status === 'removed') return '移除'
    const first = r.litellm ?? r.modelsdev
    const other = r.litellm !== null && r.litellm !== undefined && r.modelsdev !== null && r.modelsdev !== undefined && Math.abs(r.litellm - r.modelsdev) > 1e-9
      ? `<span class="muted small">models.dev ${esc(fmt(r.modelsdev))}</span>`
      : ''
    return `${esc(fmt(first))}${other}`
  }
  const table = rows.length
    ? `<div class="table-wrap"><table class="bd sync"><thead><tr><th></th><th>每百萬 token 牌價（美元）</th><th>目前</th><th>新的</th></tr></thead><tbody>${rows
        .map((r) => {
          const id = `sync-${esc(r.key)}`
          const disabled = r.status === 'overridden' ? ' disabled' : ''
          const field = fieldLabel(r.field)
          return `<tr class="${esc(r.status)}"><td><input type="checkbox" id="${id}" data-key="${esc(r.key)}"${r.ticked ? ' checked' : ''}${disabled} aria-label="套用 ${esc(r.model)} ${esc(field)}"></td><td class="name"><label for="${id}">${esc(r.model)}</label><span class="sub">${esc(field)} <span class="chip-s ${esc(r.status)}">${esc(SYNC_STATUS[r.status] || r.status)}</span></span></td><td>${esc(fmt(r.current))}</td><td class="new">${proposed(r)}</td></tr>`
        })
        .join('')}</tbody></table></div>`
    : '<p class="muted">你用的每個模型，價格都和來源一致。</p>'
  const matching = same > 0 && rows.length ? `<p class="muted small">另有 ${same} 筆價格和目前一致，沒有列出。</p>` : ''
  const note = rows.some((r) => r.status === 'flagged')
    ? '<p class="muted small">「請確認」代表價格變動 10 倍以上、付費模型出現 0 元，或這個外掛還不認得的計價方式。這些項目一律不會預先勾選。</p>'
    : ''
  return `${impact}<ul class="src-list">${sources}</ul>${table}${matching}${note}`
}
