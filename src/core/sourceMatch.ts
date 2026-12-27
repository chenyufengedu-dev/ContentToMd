// 原文定位（F30）：正文的每一段对应原文的哪几句，以及原文里哪些句子没被笔记用到。
// 只在本地比对文字，不调用 AI。按“字对”（相邻两个字）的重合程度打分，对识别错字和口头禅不敏感

export interface Sentence {
  text: string
  start: number // 在原文里的起止位置（不含 end）
  end: number
}

export interface Match {
  from: number // 句子下标，含
  to: number // 句子下标，含
  score: number // 0～1：正文这一段的字对有多少出现在这几句里
}

/** 一段至少多少个有效字才比对；太短的（比如小标题“记录问题”）容易配错 */
const MIN_BLOCK_CHARS = 6
/** 原文里少于这么多有效字的句子（“有遇到过吧”）不算“没被用到” */
const MIN_UNUSED_CHARS = 6
/** 低于这个分数就不显示对应，宁可不指也不指错 */
const MIN_SCORE = 0.4
/** 最多把相邻几句合起来当作一处来源 */
const MAX_WINDOW = 3
/** 多合一句要多付的分，避免总是选最长的窗口 */
const WINDOW_PENALTY = 0.08

/** 按句末标点切分；最后一句没有标点也保留 */
export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = []
  const re = /[^。！？!?\n]+[。！？!?]*|[。！？!?]+/g
  for (const m of text.matchAll(re)) {
    const raw = m[0]
    const lead = raw.length - raw.trimStart().length
    const t = raw.trim()
    if (!t) continue
    const start = m.index + lead
    out.push({ text: t, start, end: start + t.length })
  }
  return out
}

/** 去掉标点、空白和【?原文：…】标记的括号，只留下用来比对的字 */
function normalize(s: string): string {
  return s.replace(/【\?(原文：)?|】/g, '').replace(/[\s\p{P}\p{S}]/gu, '')
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  return out
}

/** blocks：正文里的每一段（段落、列表项、引用），按出现顺序 */
export function matchToSource(
  blocks: string[],
  transcript: string,
  replayRows?: Sentence[],
): { sentences: Sentence[]; matches: (Match | null)[]; unused: boolean[] } {
  return createSourceMatcher(transcript, replayRows)(blocks)
}

/** 一个原稿共用一份字对索引。只记住上轮正文里的段落，删除和改写不会留下历史副本。 */
export function createSourceMatcher(transcript: string, replayRows?: Sentence[]) {
  const sentences = replayRows ?? splitSentences(transcript)
  const normalized = sentences.map((s) => normalize(s.text))
  // 每个字对只记录出现过的句子编号，不为每段正文反复构造窗口集合。
  const positions = new Map<string, number[]>()
  let indexed = false
  function indexSentences() {
    normalized.forEach((sentence, i) => {
      for (const gram of bigrams(sentence)) {
        const list = positions.get(gram)
        if (list) list.push(i)
        else positions.set(gram, [i])
      }
    })
    indexed = true
  }
  const hits = new Uint32Array(sentences.length * MAX_WINDOW)
  function locate(block: string): Match | null {
    const norm = normalize(block)
    if (norm.length < MIN_BLOCK_CHARS) return null
    const target = bigrams(norm)
    hits.fill(0)
    for (const gram of target) {
      const indices = positions.get(gram)
      if (!indices) continue
      // 每个起点只记该字对第一次命中的距离，重复出现不累计。
      let previous = -1
      for (const end of indices) {
        const first = Math.max(previous + 1, end - MAX_WINDOW + 1)
        for (let from = first; from <= end; from++) hits[from * MAX_WINDOW + end - from]++
        previous = end
      }
    }
    let best: (Match & { rank: number }) | null = null
    let ambiguous = false
    for (let from = 0; from < sentences.length; from++) {
      let hit = 0
      for (let len = 1; len <= MAX_WINDOW && from + len <= sentences.length; len++) {
        hit += hits[from * MAX_WINDOW + len - 1]
        const score = hit / target.size
        const rank = score - WINDOW_PENALTY * (len - 1)
        if (!best || rank > best.rank) {
          best = { from, to: from + len - 1, score, rank }
          ambiguous = false
        } else if (rank === best.rank && best.from !== from) ambiguous = true
      }
    }
    // 普通原文对照仍取最早的匹配。回听不能猜起点，留给小节的后续段落定位。
    if (!best || best.score < MIN_SCORE || (replayRows && ambiguous)) return null
    return { from: best.from, to: best.to, score: best.score }
  }

  let previous = new Map<string, Match | null>()
  return (blocks: string[]) => {
    if (blocks.length && !indexed) indexSentences()
    const current = new Map<string, Match | null>()
    const unused = normalized.map((s) => s.length >= MIN_UNUSED_CHARS)
    const matches = blocks.map((block) => {
      let match = current.get(block)
      if (match === undefined) {
        match = previous.get(block)
        if (match === undefined) match = locate(block)
        current.set(block, match)
        if (match) for (let i = match.from; i <= match.to; i++) unused[i] = false
      }
      return match
    })
    previous = current
    return { sentences, matches, unused }
  }
}
