import { ShowPage } from 'app-bdchrome'
import { describe, expect, it, render, waitFor } from 'nitro-ui-harness'
import type { Api } from '../../src/core/api'
import { pageOf } from '../../src/core/files'
import { FileScreen } from '../../src/ui/FileScreen'
import { createScreen, Tree } from './screen'

const BRIDGE = `const send = h => window.webkit?.messageHandlers?.bdShow ? webkit.messageHandlers.bdShow.postMessage(h) : BDShow.postMessage(String(h));`
const LONG = '<a id="link" href="#end">end</a><div style="height:2000px"></div><p id="end">end</p>'

const reportOf = async (body: string, script: string) => {
  const reports: number[] = []
  const html = pageOf(`<!doctype html><html><body>${body}<script>${BRIDGE}addEventListener('load', () => { ${script} })</script></body></html>`)
  const { unmount } = await render(<ShowPage html={html} onHeight={(report) => reports.push(report)} layout={{ width: 300, height: 400 }} />)
  await waitFor(() => expect(reports.length).toBeGreaterThan(0), { timeout: 10_000 })
  await unmount()
  return reports[0]!
}

const pagesOf = async (name: string, line?: number) => {
  const text = '<h1>Report</h1>'
  const api = {
    locate: async () => ({ ok: true, status: 200, data: { id: 'a', rel: name, name, size: text.length } }),
    read: async () => ({ ok: true, status: 200, data: { text, truncated: false, binary: false } }),
  } as unknown as Api
  const screen = createScreen()
  const { unmount } = await render(
    <Tree ref={screen.ref}>
      <FileScreen path={`/home/demo/Downloads/${name}`} line={line} home="/home/demo" api={api} loadImage={() => Promise.reject(new Error('none'))} copy={() => {}} onClose={() => {}} />
    </Tree>,
  )
  await waitFor(() => expect(screen.has('Copy')).toBe(true))
  const pages = screen.props(ShowPage).length
  await unmount()
  return pages
}

describe('an HTML file', () => {
  it('scrolls inside the screen', async () => {
    expect(await reportOf(LONG, 'document.body.scrollTo(0, 500); send(Math.round(document.body.scrollTop))')).toBe(500)
  })

  it('goes to a place in the page', async () => {
    expect(await reportOf(LONG, 'link.click(); send(document.body.scrollTop)')).toBeGreaterThan(1000)
  })

  it('keeps the top of a long centered page in reach', async () => {
    const page = '<style>body{margin:0;display:flex;align-items:center;min-height:100vh}</style><div id="tall" style="height:2000px;flex-shrink:0">a</div>'
    expect(await reportOf(page, 'send(tall.getBoundingClientRect().top)')).toBe(0)
  })

  it('opens as a page, and as text when the path names a line', async () => {
    expect(await pagesOf('report.html')).toBe(1)
    expect(await pagesOf('report.html', 1)).toBe(0)
    expect(await pagesOf('report.txt')).toBe(0)
  })
})
