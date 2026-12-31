import { useRef, useState } from 'react'
import { BDChrome } from 'app-bdchrome'
import { Text, View } from 'nitro-ui-renderer'
import type { Api } from '../core/api'
import type { Link } from '../core/contract'
import type { Outbox } from '../core/outbox'
import SHARED_CHAT from '../core/shared-chat.cjs'
import { Float, PillButton } from './kit'
import { color, space, type } from './theme'

const { CONTINUE_FRESH } = SHARED_CHAT

export function LongChatNotice({ api, outbox, session, card, link }: {
  api: Pick<Api, 'longDismiss'>
  outbox: Pick<Outbox, 'send' | 'items'>
  session: string
  card: { title: string; text: string }
  link: () => Link
}) {
  const taken = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const dismiss = async () => {
    BDChrome.haptic('light')
    setError(null)
    const reply = await api.longDismiss(session)
    if (!reply.ok) setError(reply.error)
  }

  const fresh = async () => {
    if (taken.current || outbox.items(session).some((item) => item.text === CONTINUE_FRESH)) return
    if (link() !== 'live') return setError('No connection to the server')
    taken.current = true
    setBusy(true)
    setError(null)
    const item = await outbox.send(session, CONTINUE_FRESH, 'now')
    setBusy(false)
    if (item.state === 'sent') return dismiss()
    taken.current = false
    setError(item.error)
  }

  return (
    <View layout={{ paddingBottom: space.sm }}>
      <Float shape="composer" layout={{ padding: space.lg, gap: space.md }}>
        <View layout={{ gap: space.xs }}>
          <Text {...type.rowTitle} color={color.text}>{card.title}</Text>
          <Text {...type.sub} color={color.muted}>{card.text}</Text>
          {error !== null && <Text {...type.sub} color={color.red}>{error}</Text>}
        </View>
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <View layout={{ flex: 1 }}>
            <PillButton title="Continue fresh" kind="primary" size={44} busy={busy && 'Sending…'} onPress={() => void fresh()} />
          </View>
          <View layout={{ flex: 1 }}>
            <PillButton title="Dismiss" kind="ghost" size={44} disabled={busy} onPress={() => void dismiss()} />
          </View>
        </View>
      </Float>
    </View>
  )
}
