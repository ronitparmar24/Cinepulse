import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * WCAG 2.1 A/AA problems on the page as it stands (or in one part of it), once entrance animations are over.
 * Endless and scroll-driven animations never finish, so those are not waited for.
 */
export async function violations(page: Page, selector?: string) {
  await page.evaluate(async () => {
    const entering = () => document.getAnimations()
      .filter((a) => a.playState === 'running' && a.timeline instanceof DocumentTimeline && a.effect?.getComputedTiming().iterations !== Infinity);
    // One entrance often starts another (a window, then its contents), so wait until none is left.
    for (let round = 0; round < 6; round++) {
      const running = entering();
      if (!running.length) break;
      await Promise.all(running.map((a) => a.finished.catch(() => {})));
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
  });
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']);
  if (selector) builder.include(selector);
  const result = await builder.analyze();
  return result.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })) }));
}
