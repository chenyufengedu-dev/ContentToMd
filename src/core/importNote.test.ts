import { describe, expect, it } from 'vitest'
import { modelText, localImagePaths, mergeLabels, takeLeadingTitle } from './importNote'

describe('导入笔记', () => {
  it('整篇 Markdown 作为文字重新整理时，不把带有收藏想法的属性区发给模型', () => {
    const body = '正文提到 collection_thought: 不应误删'
    const text = '\uFEFF---\r\ncollection_thought: |\r\n  私人想法\r\n  第二行\r\n---\r\n' + body
    expect(modelText(text)).toBe(body)
    expect(modelText(body)).toBe(body)
    expect(modelText('---\ntitle: 旧笔记\n---\n' + body)).toBe('---\ntitle: 旧笔记\n---\n' + body)
  })

  it('开头的一级标题当标题，从正文拿掉；没有就不动', () => {
    expect(takeLeadingTitle('# 设计规则\n\n正文第一段')).toEqual({ title: '设计规则', body: '正文第一段' })
    expect(takeLeadingTitle('正文\n# 不是开头')).toEqual({ title: '', body: '正文\n# 不是开头' })
  })

  it('保留标题中的井号、缩进代码和本地收藏的一级标题', () => {
    const text = '# C# ###\n\n接口规范'
    expect(takeLeadingTitle(text, true)).toEqual({ title: 'C#', body: text })
    expect(takeLeadingTitle('# C#\n\n正文')).toEqual({ title: 'C#', body: '正文' })
    const code = '    # 代码注释\n    doWork()'
    expect(takeLeadingTitle(code)).toEqual({ title: '', body: code })
  })

  it('笔记自带的标签在前，AI 补的在后，去重限量', () => {
    expect(mergeLabels(['设计', '规范'], ['规范', '图标', '色彩'], 4)).toEqual(['设计', '规范', '图标', '色彩'])
  })

  it('数出正文里的本机图片，网址和别的文件不算', () => {
    const body =
      '![a](assets/a.png)\n![b](https://x.com/b.png)\n[文档](other.md)\n![a](assets/a.png)\n![图](assets/my%20pic.svg)'
    expect(localImagePaths(body)).toEqual(['assets/a.png', 'assets/my pic.svg'])
  })

  it('合并 Obsidian 和 Markdown 图片路径，忽略代码、转义、网络图片和其他嵌入', () => {
    const body = [
      '封面 ![[assets/资料 图.png|300]] 和 ![[图二.JPG]]',
      '![重复](assets/./资料%20图.png) ![[图二.JPG|200]]',
      '![[笔记.md]] ![[视频.mp4]] ![[https://example.com/外链.png]]',
      '`![[行内.png]]` \\![[示例.png]]',
      '```md',
      '![[代码.png]]',
      '```',
    ].join('\n')
    expect(localImagePaths(body)).toEqual(['assets/资料 图.png', '图二.JPG'])
  })

  it('合并经过子目录再返回的图片路径，保留不同目录、根目录及上级目录的同名图片', () => {
    const body = [
      '![[folder/a.png]] ![](folder/sub/../a.png) ![](folder/a/b/../../a.png)',
      '![](../folder/a.png) ![](../folder/sub/%2E%2E/a.png) ![](../../folder/a.png)',
      '![](/folder/a.png) ![](other/a.png) ![](//example.com/folder/a.png)',
    ].join('\n')
    expect(localImagePaths(body)).toEqual([
      'folder/a.png',
      '../folder/a.png',
      '../../folder/a.png',
      '/folder/a.png',
      'other/a.png',
    ])
  })

  it('按扩展名补齐导入图片的 MIME 类型，SVG 不会变空导致空白', async () => {
    const { imageMimeType } = await import('./importNote')
    expect(imageMimeType('icons/logo.svg')).toBe('image/svg+xml')
    expect(imageMimeType('a/B.JPG')).toBe('image/jpeg')
    expect(imageMimeType('a/c.png')).toBe('image/png')
    expect(imageMimeType('a/unknown.bin')).toBe('')
  })
})
it('发给模型的副本隐藏本地链接、图片和引用路径，保留网址', () => {
  const copy = modelText(
    '![图](C:\\Users\\private\\a.png)\n[资料](file:///Users/private/book.pdf)\n![图][a]\n\n[a]: /Users/private/p.png\n\n[网页](https://example.com)',
  )
  expect(copy).not.toContain('private')
  expect(copy).toContain('https://example.com')
  expect(modelText('看 ![[私人/2026/病历.png|300]] 和 ![[图.png]]')).toBe('看 ![[病历.png|300]] 和 ![[图.png]]')
})

it('只隐藏 HTML 内的本机地址，不改正文同名参数或网页地址', () => {
  const text =
    '代码示例：src=demo\n\n<a href="https://example.com"><img height="100" SRC="私密目录/a.png" srcset="私密目录/b.png 2x"></a>'
  const copy = modelText(text)
  expect(copy).not.toContain('私密目录')
  expect(copy).toContain('https://example.com')
  expect(copy).toContain('src=demo')
})

it('正文里的本机和共享盘路径只在模型副本中隐藏，保留相邻文字与标点', () => {
  const text = [
    '资料在/Users/Alex Smith/Documents/周报 草稿.pdf，周五前确认。',
    '原件 D:/2026年/12月/28日工资表.xlsx；副本 C:\\Users\\Tester\\My Notes\\发票.png。',
    '另见“\\\\office\\小组\\第一 版.docx”、file:///Volumes/Backup/材料%20A.txt 与 ~/私人/清单。',
    '命令：cat /home/tester/info.txt 和 /private/var/tmp/a.txt',
  ].join('\n')
  expect(modelText(text)).toBe(
    [
      '资料在local-file，周五前确认。',
      '原件 local-file；副本 local-file。',
      '另见“local-file”、local-file 与 local-file。',
      '命令：cat local-file 和 local-file',
    ].join('\n'),
  )
})

it('引号包住整句话时保留决定，也不能泄露带空格的目录和文件名', () => {
  expect(modelText('他说：“~/桌面/旧方案.pdf 已经作废，改用新方案，预算降到 50 万。”')).toBe(
    '他说：“local-file 已经作废，改用新方案，预算降到 50 万。”',
  )
  expect(modelText('"C:\\My Notes\\v1.0\\Annual Report.pdf was approved."')).toBe('"local-file was approved."')
  expect(modelText('“/Users/A B/个人 资料”与“~/工作/方案.pdf 备份版.docx”')).toBe('“local-file”与“local-file”')
  expect(modelText('“/Users/A/合同.pdf 私密名单.docx 作废，另行安排。”')).toBe('“local-file 作废，另行安排。”')
  expect(modelText('“/Users/A/测试.pdf，预算改至12/28执行。”')).toBe('“local-file，预算改至12/28执行。”')
})

it('中文引号中的文件名和目录只隐藏路径，保留紧跟的结论和期限', () => {
  expect(modelText('他说：“~/桌面/旧方案.pdf已经作废，预算降到 50 万。”')).toBe(
    '他说：“local-file已经作废，预算降到 50 万。”',
  )
  expect(modelText('“~/Downloads 里没有那份合同，周五前必须补交。”')).toBe(
    '“local-file 里没有那份合同，周五前必须补交。”',
  )
  expect(modelText('“C:\\My Files\\项目 A\\清单.xlsx已批准”')).toBe('“local-file已批准”')
  expect(modelText('“~/工作 资料/客户 名单”与“~/目录/合同.pdf备份版.docx”')).toBe('“local-file”与“local-file”')
  expect(modelText('`/Users/Test/Project Alpha/内部 资料`')).toBe('`local-file`')
})

it('引号内保留紧接文件的判断和否定，带空格的文件名或目录仍整体隐藏', () => {
  expect(modelText('“~/桌面/方案.pdf里的预算不对”与“~/桌面/方案.pdf是终版”')).toBe(
    '“local-file里的预算不对”与“local-file是终版”',
  )
  expect(modelText('“~/桌面/方案.pdf不要外传”')).toBe('“local-file不要外传”')
  expect(modelText('“~/笔记/名单.xls中的电话有误”')).toBe('“local-file中的电话有误”')
  expect(modelText('“~/桌面/方案.pdf是终版 备份.docx”与“~/计划.pdf的副本”')).toBe('“local-file”与“local-file”')
  expect(modelText('“~/桌面/文档.pdf里的清单/内部”与“~/桌面/报告.pdf是内部 资料”')).toBe('“local-file”与“local-file”')
})

it('引号中的文件名带逗号、扩展名或转义空格时不外发后半段', () => {
  expect(modelText('“/Users/A/项目 内部资料，客户名单/预算.xlsx”')).toBe('“local-file”')
  expect(modelText('“C:\\My Files\\财务 内部，审计\\工资表.xlsx”')).toBe('“local-file”')
  expect(modelText('“/Users/A/合同.pdf备份 张三名单”')).toBe('“local-file”')
  expect(modelText('“/Users/A/合同.pdf备份”')).toBe('“local-file”')
  expect(modelText('`./setup --file /Users/A\\ B/私密\\ 合同`')).toBe('`local-file --file local-file`')
})

it('正常网址、接口、日期、单位和普通斜杠不作本机路径处理', () => {
  const text = [
    '见 https://example.org/Users/test/file?a=/home/page 与 [链接](https://example.com/x/D:/data)',
    'GET /api/v1/users/1，12/28 前完成 A/B 测试，10 km/h，比例 3:1。',
  ].join('\n')
  expect(modelText(text)).toBe(text)
})

it('路径之后的普通网址、计量与日期仍保留', () => {
  const extra = ' https://example.com/Users/hello.pdf 12/28'
  expect(modelText('/Users/甲/内部.txt' + extra)).toBe('local-file' + extra)
  expect(modelText('file:///tmp/a.pdf 12/28 前完成')).toBe('local-file 12/28 前完成')
  expect(modelText('放在 ../附件/合同.pdf 和 "/Users/A B/第一版 (2).pdf"。')).toBe('放在 local-file 和 "local-file"。')
})

it('未加引号的多词目录和括号保密，文件名之后的说明和接口不动', () => {
  const input = [
    'C:\\Users\\Alice\\OneDrive - 公司\\内部项目\\工资表.xlsx',
    '/Users/alice/2026（归档）/内部项目/工资表.xlsx',
    '备份 /Users/alice/周报.pdf请在星期五提交。',
    '说明 /Users/alice/周报.pdf A/B 测试',
    'GET /users/42/profile',
    'https://example.org/page?q=a(b)/Users/name',
  ]
  expect(input.map(modelText)).toEqual([
    'local-file',
    'local-file',
    '备份 local-file请在星期五提交。',
    '说明 local-file A/B 测试',
    input[4],
    input[5],
  ])
})

it('保留地址旁的正常命令，隐藏带编号的文件和方括号目录', () => {
  expect(modelText('get /Users/A/下载/课程 [1].pdf')).toBe('get local-file')
  expect(modelText('资料 C:\\Users\\甲\\[内部]\\【归档】\\预算.xlsx，周五前发。')).toBe('资料 local-file，周五前发。')
})
