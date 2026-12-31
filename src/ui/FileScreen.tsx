import { useContext, useEffect, useMemo, useState } from 'react'
import { Accessible, BDChrome, ShowPage, Spinner } from 'app-bdchrome'
import { List, ListDataSource, Text, useSafeAreaInsets, View, type ListRenderers } from 'nitro-ui-renderer'
import type { Api } from '../core/api'
import type { Block } from '../core/contract'
import { chunksOf, loadFile, pageOf, type FileView, type Line } from '../core/files'
import { blocksOf } from '../core/markdown'
import { sizeOf } from './Attachments'
import { RoundButton, useCopied } from './kit'
import type { RowActions } from './rows/actions'
import { BlockView, copy, Machine, RowButton } from './rows/Blocks'
import { FilesContext } from './rows/parts'
import { color, MONO_ADVANCE, textScale } from './rows/tokens'
import { SaveButton } from './SaveButton'
import { space, type } from './theme'

type Rows = { lines: { lines: Line[]; gutter: number }; block: { id: string; block: Block; actions: Actions } }
type Actions = Pick<RowActions, 'copy' | 'loadImage'>
type TextView = Extract<FileView, { state: 'text' }>

const renderers: ListRenderers<Rows> = {
  lines: ({ item }) => (
    <View layout={{ paddingHorizontal: space.sm }}>
      {item.data.lines.map((one, i) => (
        <View key={i} style={{ background: one.hit ? color.accentSoft : undefined }} layout={{ flexDirection: 'row', gap: space.sm }}>
          <View layout={{ width: item.data.gutter, alignItems: 'flex-end' }}>
            <Machine text={one.number === null ? '' : String(one.number)} />
          </View>
          <View layout={{ flex: 1 }}>
            <Machine text={one.text} tint={color.text} />
          </View>
        </View>
      ))}
    </View>
  ),
  block: ({ item }) => (
    <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.xs }}>
      <BlockView id={item.data.id} block={item.data.block} actions={item.data.actions} />
    </View>
  ),
}

function Contents({ path, line, view, actions }: { path: string; line?: number; view: TextView; actions: Actions }) {
  const safe = useSafeAreaInsets()
  const [{ source, anchor }] = useState(() => {
    const source = new ListDataSource<Rows>()
    if (view.markdown && !line) {
      source.replaceData(blocksOf(view.text).map((block, i) => ({ key: String(i), type: 'block' as const, data: { id: `file:${path}:${i}`, block, actions } })))
      return { source, anchor: undefined }
    }
    const chunks = chunksOf(view.text, line)
    const last = chunks[chunks.length - 1]?.findLast((one) => one.number !== null)?.number ?? 1
    const gutter = Math.ceil(String(last).length * type.monoSm.fontSize * MONO_ADVANCE * textScale()) + 2
    source.replaceData(chunks.map((lines, i) => ({ key: String(i), type: 'lines' as const, data: { lines, gutter } })))
    const at = chunks.findIndex((lines) => lines.some((one) => one.hit))
    return { source, anchor: at < 0 ? undefined : { type: 'lines' as const, key: String(at) } }
  })
  return <List dataSource={source} renderers={renderers} anchorItem={anchor} contentPadding={{ top: space.sm, bottom: safe.bottom + space.lg }} layout={{ flex: 1 }} />
}

function Note({ title, message, action, onAction }: { title: string; message?: string; action?: string; onAction?: () => void }) {
  return (
    <View layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.xl }}>
      <Text {...type.callout} color={color.muted} textAlign="center">{title}</Text>
      {message ? <Text {...type.sub} color={color.dim} textAlign="center">{message}</Text> : null}
      {action && <RowButton title={action} onTap={onAction!} />}
    </View>
  )
}

export function FileScreen({ path, line, home, api, loadImage, copy: write, onClose }: {
  path: string
  line?: number
  home: string
  api: Pick<Api, 'locate' | 'read'>
  loadImage: RowActions['loadImage']
  copy: (text: string) => void
  onClose: () => void
}) {
  const safe = useSafeAreaInsets()
  const files = useContext(FilesContext)
  const [view, setView] = useState<FileView | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useCopied()
  const actions = useMemo(() => ({ copy: write, loadImage }), [write, loadImage])

  useEffect(() => {
    let current = true
    setView(null)
    loadFile(api, path).then((next) => {
      if (current) setView(next)
    })
    return () => {
      current = false
    }
  }, [api, path, attempt])

  const found = view && 'name' in view ? view : null
  const name = found?.name ?? path.slice(path.lastIndexOf('/') + 1)
  const short = home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path

  return (
    <View style={{ background: color.bg2 }} layout={{ flex: 1, paddingTop: space.lg, paddingLeft: safe.left, paddingRight: safe.right }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingLeft: space.lg, paddingRight: space.sm, paddingBottom: space.sm }}>
        <View layout={{ flex: 1, gap: 2 }}>
          <Text {...type.rowTitle} color={color.text} numberOfLines={1} iosRenderer="core-text" ellipsizeMode="tail">{name}</Text>
          <Text {...type.sub} color={color.dim} numberOfLines={2}>{found ? `${short} · ${sizeOf(found.size)}` : short}</Text>
        </View>
        {view?.state === 'text' && !view.truncated && (
          <RoundButton
            icon={copied ? 'check' : 'copy'}
            label={copied ? 'Copied' : 'Copy'}
            tint={copied ? color.green : color.text}
            fill={color.surface2}
            onPress={() => {
              copy(actions, view.text)
              setCopied(true)
            }}
          />
        )}
        {found && <SaveButton path={path} name={found.name} fill={color.surface2} />}
        <RoundButton
          icon="x"
          label="Close"
          tint={color.text}
          fill={color.surface2}
          onPress={() => {
            BDChrome.haptic('light')
            onClose()
          }}
        />
      </View>
      <View style={{ background: color.line }} layout={{ height: 1 }} />
      {view?.state === 'text' && view.truncated ? (
        <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.xs }}>
          <Text {...type.sub} color={color.amber}>Too long: only the first 2 MB are shown</Text>
        </View>
      ) : null}
      {view === null ? (
        <View layout={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Accessible label="Loading" role="image">
            <Spinner color={color.dim} size={20} lineWidth={2} animating />
          </Accessible>
        </View>
      ) : view.state === 'text' && view.html && !view.truncated && !line ? (
        <View style={{ background: '#ffffff' }} layout={{ flex: 1 }}>
          <ShowPage html={pageOf(view.text)} onGone={() => setView({ state: 'lost', message: 'The page stopped working' })} layout={{ flex: 1 }} />
        </View>
      ) : view.state === 'text' ? (
        <Contents path={path} line={line} view={view} actions={actions} />
      ) : view.state === 'media' ? (
        <Note title={view.name} action="Open" onAction={() => files.open(path)} />
      ) : view.state === 'unsupported' ? (
        <Note title="No preview on the phone for this file type" />
      ) : view.state === 'refused' ? (
        <Note title="Can't show this file" message={view.message} />
      ) : (
        <Note title="Couldn't load the file" message={view.message} action="Try again" onAction={() => setAttempt(attempt + 1)} />
      )}
    </View>
  )
}
