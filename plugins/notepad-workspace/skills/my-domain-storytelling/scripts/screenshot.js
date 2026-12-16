#!/usr/bin/env node
// Screenshots every story tab of a my-domain-storytelling HTML file with all steps shown.
// Usage: node screenshot.js <story.html> [outDir]   (needs: npm i -g playwright, or npx playwright install chromium)
// Element screenshots wait for "stable" elements and hang on the infinite pulse/dash animations, so this
// clips a page screenshot with animations disabled instead.
const path = require('path');
const { chromium } = require('playwright');

(async () => {
  const file = path.resolve(process.argv[2] || '');
  const outDir = path.resolve(process.argv[3] || '/tmp');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  await page.goto('file://' + file);
  const tabs = await page.evaluate(() => [...document.querySelectorAll('#tabs button')].map(b => b.textContent));
  for (let i = 0; i < tabs.length; i++) {
    const isStory = await page.evaluate(i => {
      document.querySelectorAll('#tabs button')[i].click();
      const all = [...document.querySelectorAll('.controls button')].find(b => b.textContent.includes('Show all'));
      if (all) all.click();
      window.scrollTo(0, 0);
      return !!all;
    }, i);
    const selector = isStory ? '.canvas' : 'main';
    const box = await page.evaluate(sel => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height };
    }, selector);
    const out = path.join(outDir, `story-${i + 1}.png`);
    await page.screenshot({ path: out, clip: box, fullPage: true, animations: 'disabled' });
    console.log(out, '←', tabs[i]);
  }
  await browser.close();
})();
