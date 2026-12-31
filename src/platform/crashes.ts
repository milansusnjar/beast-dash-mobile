export function catchErrors(report: (error: unknown) => void) {
  const { setTimeout, setInterval, reportError } = globalThis
  const guard = <Args extends unknown[]>(callback: (...args: Args) => void) => (...args: Args) => {
    try {
      callback(...args)
    } catch (error) {
      report(error)
      throw error
    }
  }
  globalThis.setTimeout = ((callback: () => void, ms?: number) => setTimeout(guard(callback), ms)) as typeof globalThis.setTimeout
  globalThis.setInterval = ((callback: () => void, ms?: number) => setInterval(guard(callback), ms)) as typeof globalThis.setInterval
  globalThis.reportError = (error: unknown) => {
    report(error)
    reportError(error)
  }
  const track: unknown = Reflect.get(HermesInternal, 'enablePromiseRejectionTracker')
  if (typeof track === 'function') {
    track.call(HermesInternal, { allRejections: true, onUnhandled: (_id: number, rejection: unknown) => report(rejection) })
  }
}
