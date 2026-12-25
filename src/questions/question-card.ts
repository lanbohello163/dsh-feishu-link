type CardObject = Record<string, unknown>

export interface QuestionCardOptionState {
  /** Submitted answer value (the label without the recommendation suffix). */
  label: string
  displayLabel: string
  description?: string
  recommended?: boolean
}

export interface QuestionCardQuestionState {
  id: string
  question: string
  detail?: string
  header?: string
  multiSelect: boolean
  options: readonly QuestionCardOptionState[]
  selected: readonly string[]
  custom?: string
  committed: boolean
  awaitingText?: boolean
}

export interface QuestionCardState {
  requestId: string
  questions: readonly QuestionCardQuestionState[]
  settled: boolean
  cancelled?: boolean
  /** Settled because the Desktop question UI answered first (race mode). */
  answeredOnDesktop?: boolean
}

const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i

/** Mirror DSH Web's convention: the submitted value drops the "(Recommended)" suffix. */
export function splitRecommendedLabel(label: string): { label: string; recommended: boolean } {
  const recommended = RECOMMENDED_SUFFIX.test(label)
  return { label: recommended ? label.replace(RECOMMENDED_SUFFIX, '') : label, recommended }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

function button(label: string, value: Record<string, unknown>, type: string = 'default'): CardObject {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: truncate(label, 60) },
    type,
    behaviors: [{ type: 'callback', value }],
  }
}

/** Interactive Feishu card for DSH's ask_user_question requests. */
export function buildQuestionCard(state: QuestionCardState): CardObject {
  const elements: CardObject[] = []
  if (!state.settled) {
    elements.push({ tag: 'markdown', content: 'DSH 需要你的回答才能继续。请点击选项，或按提示直接回复文字。' })
  }
  state.questions.forEach((question, questionIndex) => {
    const heading = question.header?.trim()
    const title = heading === undefined || heading.length === 0 ? `问题 ${questionIndex + 1}` : `问题 ${questionIndex + 1} · ${heading}`
    const parts = [`**${title}**`, question.question]
    if (question.detail !== undefined && question.detail.trim().length > 0) parts.push(truncate(question.detail.trim(), 1_500))
    if (!question.committed && question.multiSelect) parts.push('（可多选：选好后点「提交此题」）')
    elements.push({ tag: 'markdown', content: parts.join('\n') })

    if (question.committed) {
      const answer = question.selected.length > 0 ? question.selected.join('、') : ''
      const custom = question.custom?.trim() ?? ''
      const summary = [answer, custom].filter(text => text.length > 0).join('；')
      elements.push({ tag: 'markdown', content: summary.length > 0 ? `✅ 已回答：${truncate(summary, 500)}` : '⏭ 已跳过此题' })
      return
    }
    if (state.settled) return

    question.options.forEach((option, optionIndex) => {
      const isSelected = question.selected.includes(option.label)
      elements.push(button(
        `${question.multiSelect && isSelected ? '✅ ' : ''}${option.displayLabel}`,
        {
          type: 'question:pick',
          requestId: state.requestId,
          questionId: question.id,
          optionIndex,
        },
        !question.multiSelect && isSelected ? 'primary' : 'default',
      ))
      if (option.description !== undefined && option.description.trim().length > 0) {
        elements.push({ tag: 'markdown', content: `　${truncate(option.description.trim(), 300)}` })
      }
    })

    if (question.awaitingText === true) {
      elements.push({ tag: 'markdown', content: '✍️ 请直接回复一条文字作为本题答案（发送 `/cancel` 可跳过此题）。' })
    } else {
      if (question.multiSelect) {
        elements.push(button('提交此题', {
          type: 'question:submit', requestId: state.requestId, questionId: question.id,
        }, 'primary'))
      }
      elements.push(button('其他…（回复文字）', {
        type: 'question:text', requestId: state.requestId, questionId: question.id,
      }))
      elements.push(button('跳过此题', {
        type: 'question:skip', requestId: state.requestId, questionId: question.id,
      }))
    }
    if (question.awaitingText === true) {
      elements.push(button('跳过此题', {
        type: 'question:skip', requestId: state.requestId, questionId: question.id,
      }))
    }
  })
  if (state.settled) {
    elements.push({
      tag: 'markdown',
      content: state.cancelled
        ? '**问题已取消，等待已结束。**'
        : state.answeredOnDesktop === true
          ? '**已在桌面端回答，DSH 会继续处理。此卡片不再需要操作。**'
          : '**答案已提交，DSH 会继续处理。**',
    })
  }
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: state.settled ? (state.cancelled ? 'grey' : 'green') : 'orange',
      title: {
        tag: 'plain_text',
        content: state.settled
          ? (state.cancelled ? 'DSH 提问 · 已取消' : state.answeredOnDesktop === true ? 'DSH 提问 · 桌面端已回答' : 'DSH 提问 · 已回答')
          : 'DSH 提问 · 等待回答',
      },
    },
    body: { elements },
  }
}
