import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mockApi } from '../helpers/mock-api';

/**
 * AA14-T6: Core Web Vitals on three key screens, the record list, a record
 * form and a dashboard, over a throttled "Fast 3G" link and a 4x slower CPU,
 * against the API mock (the browser's own cost: the server is not timed).
 *
 * LCP is the last `largest-contentful-paint` entry before the first input;
 * INP is the longest `event` entry (interaction to next paint) after one
 * keyboard and one pointer interaction on the screen. A screen over 2.5 s
 * LCP or 200 ms INP fails; every number goes to `perf/results.json`, which
 * the release gate keeps.
 */

const LCP_LIMIT_MS = 2500;
const INP_LIMIT_MS = 200;

const SCREENS: { name: string; path: string }[] = [
  { name: 'record list', path: '/xrm/entity/account/list' },
  { name: 'record form', path: '/xrm/entity/account/form' },
  { name: 'dashboard', path: '/xrm/dashboard' },
];

const RESULTS = join(__dirname, 'results.json');

/**
 * Where an LCP went, for the next person who has to bring it down: the
 * element that painted last, and every resource the page fetched before it,
 * with when it started and finished (ms from navigation) and its bytes.
 */
interface Trace {
  lcp_element: string;
  first_contentful_paint: number;
  resources: { name: string; kind: string; start: number; end: number; bytes: number }[];
  /** Every LCP candidate, in order: when, and which element. */
  lcp_candidates?: { at: number; element: string }[];
  /** Frames over 50 ms before LCP (`long-animation-frame`), with the scripts
   * that ran longest in each: where the main thread went. */
  long_frames?: { start: number; duration: number; blocking: number; scripts: { source: string; invoker: string; duration: number }[] }[];
}

interface Vitals { lcp: number; inp: number; trace?: Trace }

function record(name: string, vitals: Vitals): void {
  mkdirSync(dirname(RESULTS), { recursive: true });
  let all: Record<string, Vitals> = {};
  try {
    all = JSON.parse(readFileSync(RESULTS, 'utf8')) as Record<string, Vitals>;
  } catch {
    all = {};
  }
  all[name] = vitals;
  writeFileSync(RESULTS, `${JSON.stringify(all, null, 2)}\n`);
}

for (const screen of SCREENS) {
  test(`${screen.name} meets the Core Web Vitals limits`, async ({ page }) => {
    await mockApi(page);
    const cdp = await page.context().newCDPSession(page);
    // Chrome DevTools' "Fast 3G": 150 ms latency, 1.6 Mbps down, 750 Kbps up.
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(() => {
      const w = window as unknown as {
        __lcp: number; __inp: number; __lcpElement: string;
        __lcpCandidates: { at: number; element: string }[];
        __frames: PerformanceEntry[];
      };
      w.__lcp = 0;
      w.__inp = 0;
      w.__lcpElement = '';
      w.__lcpCandidates = [];
      w.__frames = [];
      try {
        new PerformanceObserver(list => { w.__frames.push(...list.getEntries()); })
          .observe({ type: 'long-animation-frame', buffered: true } as PerformanceObserverInit);
      } catch {
        // An older Chrome without long-animation-frame: no frame list.
      }
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          w.__lcp = entry.startTime;
          const el = (entry as PerformanceEntry & { element?: Element | null }).element;
          w.__lcpElement = el
            ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].join('.')}` : ''} "${(el.textContent ?? '').trim().slice(0, 40)}"`
            : '';
          w.__lcpCandidates.push({ at: Math.round(entry.startTime), element: w.__lcpElement });
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) w.__inp = Math.max(w.__inp, entry.duration);
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    });

    await page.goto(screen.path);
    await page.waitForLoadState('networkidle');
    const lcp = await page.evaluate(() => (window as unknown as { __lcp: number }).__lcp);
    const trace = await page.evaluate((until: number): Trace => {
      const w = window as unknown as {
        __lcpElement: string;
        __lcpCandidates: { at: number; element: string }[];
        __frames: (PerformanceEntry & {
          blockingDuration?: number;
          scripts?: { sourceURL: string; sourceFunctionName: string; invoker: string; duration: number }[];
        })[];
      };
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter(r => r.startTime <= until)
        .map(r => ({
          name: new URL(r.name).pathname,
          kind: r.initiatorType,
          start: Math.round(r.startTime),
          end: Math.round(r.responseEnd),
          bytes: r.transferSize,
        }));
      return {
        lcp_element: w.__lcpElement,
        first_contentful_paint: Math.round(fcp?.startTime ?? 0),
        resources,
        lcp_candidates: w.__lcpCandidates,
        long_frames: w.__frames.filter(f => f.startTime <= until).map(f => ({
          start: Math.round(f.startTime),
          duration: Math.round(f.duration),
          blocking: Math.round(f.blockingDuration ?? 0),
          scripts: [...(f.scripts ?? [])]
            .sort((a, b) => b.duration - a.duration)
            .slice(0, 3)
            .map(x => ({
              source: `${x.sourceURL ? new URL(x.sourceURL).pathname : ''}${x.sourceFunctionName ? ` ${x.sourceFunctionName}` : ''}`,
              invoker: x.invoker,
              duration: Math.round(x.duration),
            })),
        })),
      };
    }, lcp);
    // Two interactions: a key press and a click on the page's main area.
    await page.keyboard.press('Tab');
    await page.mouse.click(10, 200);
    await page.waitForTimeout(500);
    const inp = await page.evaluate(() => (window as unknown as { __inp: number }).__inp);

    record(screen.name, { lcp: Math.round(lcp), inp: Math.round(inp), trace });
    expect(lcp, `${screen.name} LCP`).toBeLessThanOrEqual(LCP_LIMIT_MS);
    expect(inp, `${screen.name} INP`).toBeLessThanOrEqual(INP_LIMIT_MS);
  });
}
