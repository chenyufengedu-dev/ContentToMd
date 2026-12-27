import { describe, expect, it } from 'vitest'
import { createSourceMatcher, matchToSource, splitSentences } from './sourceMatch'
import { SAMPLE_JOB } from '../../dev/sample'

const TRANSCRIPT = SAMPLE_JOB.transcript!

it('编辑只重新匹配改过的段落，移动、重复和删除后重新统计未使用的原句', () => {
  const first = '春季油菜花已经开了。'
  const second = '当地游客可以乘坐缆车上山。'
  const source = first + second
  const rows = splitSentences(source)
  const match = createSourceMatcher(source, rows)
  const before = match([first, second])
  const after = match([second, second, '短句'])
  expect(before.matches[1]).not.toBeNull()
  expect(after.matches[0]).toBe(before.matches[1])
  expect(after.matches[1]).toBe(after.matches[0])
  expect(after.matches[2]).toBeNull()
  expect(after.unused).toEqual([true, false])
  expect(match([first]).unused).toEqual([false, true])
  expect(match([second]).matches[0]).not.toBe(before.matches[1])
})

describe('splitSentences', () => {
  it('按句末标点切分，记下每句在原文里的位置', () => {
    const s = splitSentences('第一个重点呢叫做记录问题。第二个重点呢叫做摘录线索！有遇到过吧？')
    expect(s.map((x) => x.text)).toEqual(['第一个重点呢叫做记录问题。', '第二个重点呢叫做摘录线索！', '有遇到过吧？'])
    expect(s[1]).toMatchObject({ start: 13, end: 26 })
  })

  it('最后一句没有标点也保留，空白不算一句', () => {
    expect(splitSentences('好的。\n\n后面还有').map((x) => x.text)).toEqual(['好的。', '后面还有'])
  })
})

describe('matchToSource：正文一段对应原文哪里', () => {
  const sentences = splitSentences(TRANSCRIPT)
  const textOf = (blockIdx: number, r: ReturnType<typeof matchToSource>) => {
    const m = r.matches[blockIdx]
    return m
      ? sentences
          .slice(m.from, m.to + 1)
          .map((x) => x.text)
          .join('')
      : null
  }

  it('识别错字、口头禅都不影响找到原句', () => {
    const r = matchToSource(['摘录原句要页码，记录观点要问题，补充例子要过程。'], TRANSCRIPT)
    expect(textOf(0, r)).toContain('摘录原句要记出处页码，记录观念要问题，补充例子要过程')
  })

  it('改写过但意思和用字接近的要点也能找到', () => {
    const r = matchToSource(['你用熟悉的例子检验观点、记录条件，再把实践结果补充到笔记里。'], TRANSCRIPT)
    expect(textOf(0, r)).toContain('当你用自己熟悉的例子去检验书里的观点')
  })

  it('带【?原文：…】标记的段落按去掉标记后的文字比对', () => {
    const r = matchToSource(['这是读书摘记的方法，叫“先记页码再回顾【?原文：先记页马再回顾】”。'], TRANSCRIPT)
    expect(textOf(0, r)).toContain('这是读书摘记的方法')
  })

  it('原文里没有的内容不硬配', () => {
    const r = matchToSource(['发布时可以设置基础、进阶或挑战难度，并选择全班或指定学生。'], TRANSCRIPT)
    expect(r.matches[0]).toBeNull()
  })

  it('太短的段落（比如只有几个字）不比对', () => {
    expect(matchToSource(['记录问题'], TRANSCRIPT).matches[0]).toBeNull()
  })

  it('样本笔记的每一条要点都能定位到原文', () => {
    const blocks = SAMPLE_JOB.draft!.body.split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2))
    const r = matchToSource(blocks, TRANSCRIPT)
    expect(r.matches.filter((m) => m === null)).toHaveLength(0)
  })
})

describe('matchToSource：原文里没被用到的句子', () => {
  it('笔记没写到的有内容的句子标为未用到，很短的语气句不标', () => {
    const r = matchToSource(['摘录原句要页码，记录观点要问题，补充例子要过程。'], TRANSCRIPT)
    const sentences = splitSentences(TRANSCRIPT)
    const unused = sentences.filter((_, i) => r.unused[i]).map((x) => x.text)
    expect(unused.join('')).toContain('检索索引')
    expect(unused).not.toContain('有遇到过吧。')
    const matched = r.matches[0]!
    for (let i = matched.from; i <= matched.to; i++) expect(r.unused[i]).toBe(false)
  })
})

it('相邻句重复的字对只算一次，同分时仍选最早的窗口', () => {
  const r = matchToSource(['甲乙丙丁戊己庚辛'], '甲乙丙丁。丙丁戊己庚辛。甲乙丙丁。丙丁戊己庚辛。')
  expect(r.matches).toEqual([{ from: 0, to: 1, score: 1 }])
  expect(r.unused[3]).toBe(true)
})
