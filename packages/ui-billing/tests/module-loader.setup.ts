/**
 * jsdom ModuleLoader shim for the DSH client bundles.
 *
 * The published @deepseek-ai/dsh-client-* packages ship their browser halves
 * as DSH client bundles: `window.__ModuleLoader__.load({ id, factory })`
 * registrations that only the web shell's module system executes. This setup
 * installs a minimal loader that runs each factory with a synchronous
 * `require` (anchored in packages/ui-billing's node_modules) and records the
 * bundle exports under `window.__DSH_BUNDLE_EXPORTS__[id]`, so specs can pull
 * the real SlotRegistry / locale plugin faces without reimplementing the
 * harness's client module system.
 *
 * Only the jsdom suites (ui-billing) install the shim; the node suites
 * (llm-billing) never see a window.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

type BundleRegistration = {
  id: string
  factory: (require: (specifier: string) => unknown) => unknown
}

type ModuleLoaderTarget = {
  load: (registration: BundleRegistration) => void
}

/**
 * The shell's synchronous `require` also exposes `asset(path)`, which resolves
 * a shipped bundle asset (chat's CSS mask image uses it) to its served URL.
 * jsdom never fetches those URLs, so the specifier itself is a stable stand-in.
 */
type BundleRequire = ((specifier: string) => unknown) & { asset?: (specifier: string) => string }

declare global {
  interface Window {
    __ModuleLoader__?: ModuleLoaderTarget
    __DSH_BUNDLE_EXPORTS__?: Record<string, unknown>
  }
}

// Some jsdom setups expose `window` without a Storage area (an opaque origin
// has none). Specs exercise the persisted balance-day record through
// `window.localStorage`, so install an in-memory stand-in when the environment
// has none — the same shim pattern as ResizeObserver above.
if (typeof window !== 'undefined' && typeof window.localStorage === 'undefined') {
  const store = new Map<string, string>()
  ;(window as unknown as { localStorage: Storage }).localStorage = {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => { store.set(key, String(value)) },
    removeItem: (key: string): void => { store.delete(key) },
    clear: (): void => { store.clear() },
    key: (index: number): string | null => [...store.keys()][index] ?? null,
    get length(): number { return store.size },
  }
}

// jsdom has no ResizeObserver; the 0.1.7 Tooltip holds its bubble hidden until
// an observer callback reports the laid-out border box. Synchronously report a
// plausible size so bubbles render immediately under testing-library.
if (typeof window !== 'undefined' && typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserverStub {
    callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(target: Element): void {
      this.callback(
        [{ target, borderBoxSize: [{ inlineSize: 200, blockSize: 40 }] }] as ResizeObserverEntry[],
        this,
      )
    }
    unobserve(): void {}
    disconnect(): void {}
  }
}

if (typeof window !== 'undefined') {
  // Anchored inside packages/ui-billing so node resolution walks that
  // package's node_modules first (react, react-dom, cordis, slots, …).
  const requireFromUiBilling = createRequire(
    join(process.cwd(), 'packages/ui-billing/tests/module-loader.setup.ts'),
  )
  const bundleExports: Record<string, unknown> = {}
  window.__DSH_BUNDLE_EXPORTS__ = bundleExports
  // The locale bundle renders through two primitives components, but its
  // package cannot be required natively: lib/index.js imports .module.css
  // files. The tests never render locale UI, so inert component stubs are
  // enough to keep the bundle's factory loadable.
  const primitivesStub = {
    IconChevronDownOutline14: () => null,
    Menu: () => null,
  }
  window.__ModuleLoader__ = {
    load(registration) {
      const requireFn: BundleRequire = (specifier: string): unknown => {
        if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
        // A bundle requiring another client bundle resolves to the already
        // registered exports (loader ids are package names; the caller may
        // spell the /client subpath).
        const bundleId = specifier.endsWith('/client')
          ? specifier.slice(0, -'/client'.length)
          : specifier
        if (bundleId in bundleExports) return bundleExports[bundleId]
        // The specifier may name a bundle that has not been imported yet:
        // requiring its package /client entry executes its ModuleLoader
        // registration, which this shim runs synchronously and records under
        // the package id — recheck the table before returning the raw module
        // (a Node require of a bundle file yields an empty exports object,
        // because the factory's exports live in the registration table).
        const resolved = requireFromUiBilling(specifier)
        if (bundleId in bundleExports) return bundleExports[bundleId]
        return resolved
      }
      requireFn.asset = (specifier: string): string => specifier
      bundleExports[registration.id] = registration.factory(requireFn)
    },
  }
}
