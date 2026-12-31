import { buildMarkdown } from './note'
import { OTHER_DOMAIN_ID } from './config'

export const WELCOME_TITLE = '欢迎使用 ContentToMd'

/** 本地说明笔记，不调用模型或产生服务费用。 */
export function buildWelcomeNote(domain: string, created: string, system: string): string {
  return buildMarkdown(
    {
      title: WELCOME_TITLE,
      domainId: OTHER_DOMAIN_ID,
      tags: [],
      keywords: [],
      summary: '笔记以 Markdown 格式保存在自己的收藏库里，随时可以搜索和编辑。',
      body: `## 第一次收藏
1. 在「新增」页粘贴一段想保留的文字。
2. 确认「AI 整理」已关闭，点击「下一步」。如有提示，选「继续收藏」。
3. 核对标题和保存位置，点击「保存到收藏库」。

也可以直接粘贴截图、拖入文件或点击「上传文件」。手机里的内容可以先用隔空投送、文件传输助手、数据线或网盘传到电脑。

## 先收藏，后整理
关闭「AI 整理」后，完整的音频或视频会保存到收藏库的附件中，暂不转写。

需要整理时，从「收藏库」打开笔记，点击「AI 整理」，选择方式后点击「开始整理」。对照原笔记核对结果，点击「应用整理结果」，再点「保存修改」。

## 选哪种整理方式
- **本地收藏** 保留文字、原图和原始音视频。PDF 和 Word 文档只保存提取出的文字。
- **要点提炼** 从长文章、视频或音频中整理出重点。
- **原文精修** 理顺表达，尽量保留原意和细节。
- **视觉收藏** 记录图片的配色和布局，也可手动截取视频画面。要让 AI 分析视频画面，请开启「结合视频画面整理」。
- **提取内容** 提取图片中的文字，或保留录音和视频的完整转写稿。
- **导入笔记** 保留已有 Markdown 笔记的正文，由 AI 补充标题、领域和标签。

## 费用怎么算
本地收藏不产生 AI 服务费用。这篇欢迎笔记也在本地生成。

在「设置」里填写 AI 服务单价后，保存笔记时可查看本次估算费用。「设置」里还可以查看本月和累计费用。实际扣费以服务商账单为准。

## 遇到问题
使用过程中如遇问题，可通过“设置 → 关于 → 反馈问题”联系作者。反馈时请提供操作步骤、截图、软件版本和 ${system} 版本，请勿包含 API 密钥或私人内容。`,
      image_captions: [],
    },
    { domain, type: '文字', mode: '本地收藏', source: '', platform: '', author: '', created, cover: '' },
  )
}
