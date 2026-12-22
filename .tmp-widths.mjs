import { chromium } from 'playwright';
const out = '/tmp/claude-1000/s/840524253734/scratchpad';
const CART = JSON.stringify([{ id: 'cf-pitalito-sidra', name: 'Pitalito Sidra', price: 65000, image: '/assets/img/cafe/pitalito-sidra.webp', qty: 1 }]);
const HIDE = '#langSuggest,#langSuggestBackdrop,#cookieBanner,astro-dev-toolbar{display:none!important}';
const browser = await chromium.launch();
const shots = new Set([390, 600, 834, 1024, 1440]);
for (const lang of ['es', 'en']) for (const w of [360, 390, 480, 481, 540, 600, 768, 834, 900, 1023, 1024, 1180, 1440]) {
  const mobile = w <= 480;
  const ctx = await browser.newContext({ viewport: { width: w, height: 1000 }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: w < 1024 });
  await ctx.addInitScript(([c, css]) => { localStorage.setItem('dbyo-cart', c); document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); }); }, [CART, HIDE]);
  await ctx.route('**/api/orders**', (r) => r.abort());
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  let row;
  try {
    await page.goto(`http://localhost:4321${lang === 'en' ? '/en' : ''}/checkout`); await page.waitForSelector('#checkoutLayout[style*="grid"]', { timeout: 8000 }); await page.waitForTimeout(400);
    const m = () => page.evaluate(() => {
      const visible = [...document.querySelectorAll('[data-panel]')].find((p) => !p.hidden);
      const ctrls = [...visible.querySelectorAll('.co-input,.co-select')].filter((e) => e.offsetParent);
      const ws = ctrls.map((e) => [e.id, Math.round(e.getBoundingClientRect().width)]).sort((a, b) => a[1] - b[1]);
      const cut = ctrls.filter((e) => e.tagName === 'SELECT').filter((s) => { const c = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(s); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; const room = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); return [...s.options].some((o) => c.measureText(o.textContent).width > room + 1 && (s.id !== 'fCity' || o.selected)); }).map((s) => s.id);
      const bar = getComputedStyle(document.getElementById('coMobileBar')).display !== 'none';
      const col = Math.round(document.querySelector('.co-form-col').getBoundingClientRect().width);
      const sum = document.querySelector('.co-summary-col').getBoundingClientRect();
      const names = [...document.querySelectorAll('.co-sum-item__name')].filter((e) => e.offsetParent).map((e) => e.scrollHeight > e.clientHeight + 1);
      const legal = [...document.querySelectorAll('.co-legal')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().height));
      return { overflow: document.documentElement.scrollWidth > innerWidth, col, beside: sum.left > 300, bar, min: ws[0] ? ws[0].join(':') : '-', cut, nameCut: names.some(Boolean), legal };
    });
    const s1 = await m();
    if (shots.has(w) && lang === 'es') await page.screenshot({ path: `${out}/r${w}-paso1.png` });
    await page.fill('#fName', 'Cliente Demo'); await page.fill('#fDocNumber', '1020304050'); await page.fill('#fEmail', 'demo@example.com'); await page.fill('#fPhone', '3001234567');
    await page.click(w < 1024 ? '#coMbPayBtn' : '#coNext1'); await page.waitForTimeout(400);
    await page.selectOption('#fDept', 'Valle del Cauca'); await page.selectOption('#fCity', 'Guadalajara de Buga'); await page.fill('#fAddr', 'Calle 80 # 20-15'); await page.waitForTimeout(1200);
    const s2 = await m();
    if (shots.has(w) && lang === 'es') await page.screenshot({ path: `${out}/r${w}-paso2.png` });
    await page.click(w < 1024 ? '#coMbPayBtn' : '#coNext2'); await page.waitForTimeout(400);
    const s3 = await m();
    const step = await page.evaluate(() => document.getElementById('checkoutLayout').dataset.step);
    if (shots.has(w)) await page.screenshot({ path: `${out}/r${w}-paso3-${lang}.png`, fullPage: true });
    row = { step, col: s1.col, beside: s1.beside, bar: s1.bar, p1min: s1.min, p1cut: s1.cut, p2min: s2.min, p2cut: s2.cut, p3: { nameCut: s3.nameCut, legal: s3.legal }, overflow: s1.overflow || s2.overflow || s3.overflow, errs };
  } catch (e) { row = { fallo: e.message.split('\n')[0], errs }; }
  console.log(lang, w, JSON.stringify(row));
  await ctx.close();
}
await browser.close();
