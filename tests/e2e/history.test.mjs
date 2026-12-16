import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { historyFixture } from '../history-fixture.mjs'
import { historyServer } from '../history-smoke.mjs'

const captions = {
  29: 'A long caption for a quiet day at the spring. Follow the marked path and keep the water clean. Bring a bottle and take your litter home. 🌿',
  30: 'טיול ליד המעיין • שמרו על המים נקיים ועל השביל מסומן\n' + 'אבגדהוזחטי'.repeat(8) + ' · End',
}
const counts = { writes: 0, unexpected: 0, jobs: 0 }
const output = 'playwright-report/history/'

test('History preview', async (t) => {
  const fixture = await historyFixture(t, captions)
  const server = historyServer(fixture)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  t.after(() => server.close())
  const browser = await chromium.launch({
    chromiumSandbox: true,
    executablePath:
      process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'UTC' })
  const blocked = [],
    errors = []
  await context.route('**/*', (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (
      req.method() === 'GET' &&
      u.origin === origin &&
      /^\/(?:|fixture\.js|fixture\/(?:workspace|media|preview)|mark\.svg|assets\/[\w.-]+\.(?:css|js|woff2))$/.test(
        u.pathname,
      )
    )
      return route.continue()
    blocked.push(u.pathname)
    return route.abort()
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  const panel = page.locator('section.preview')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const hit = (name) => button(name).click()
  const wait = (text) => panel.getByText(text, { exact: false }).first().waitFor()
  const picker = panel.getByRole('combobox')
  const inspect = panel.locator('summary')
  const state = async (pub, dm) => {
    const rows = await panel.locator('tbody tr').evaluateAll((rows) =>
      rows.map((r) =>
        [...r.cells]
          .slice(1)
          .map((c) => c.innerText)
          .join('/'),
      ),
    )
    assert.deepEqual(rows, [pub, dm])
  }
  const viewport = async (width, lang, name) => {
    await page.setViewportSize({ width, height: 844 })
    await page.evaluate(() => document.fonts.ready)
    const geometry = await panel.evaluate((el) => {
      const picker = el.querySelector('.historyPicker')
      const visible = picker?.querySelector('bdi')
      const bounds = el.getBoundingClientRect()
      const controls = [...el.querySelectorAll('button,select,table,summary,.historyPicker')].map((c) =>
        c.getBoundingClientRect(),
      )
      const range = document.createRange()
      if (visible) range.selectNodeContents(visible)
      const rects = visible ? [...range.getClientRects()] : []
      const label = visible?.parentElement.getBoundingClientRect()
      return {
        lang: el.lang,
        dir: getComputedStyle(el).direction,
        width: document.documentElement.scrollWidth,
        panelOverflow: el.scrollWidth - el.clientWidth,
        controlsInside: controls.every((r) => r.left >= bounds.left - 1 && r.right <= bounds.right + 1),
        textInside: rects.every(
          (r) =>
            r.left >= label.left - 1 &&
            r.right <= label.right + 1 &&
            r.top >= label.top - 1 &&
            r.bottom <= label.bottom + 1,
        ),
        lines: new Set(rects.map((r) => Math.round(r.top))).size,
        focus: picker && getComputedStyle(picker).outlineStyle,
      }
    })
    await panel.screenshot({
      path: output + name + '-' + lang + '-' + width + '.png',
      animations: 'disabled',
    })
    assert.equal(geometry.width, width)
    assert.equal(geometry.panelOverflow, 0)
    assert.ok(geometry.controlsInside && geometry.textInside, JSON.stringify(geometry))
    assert.equal(geometry.lang, lang)
    assert.equal(geometry.dir, lang === 'he' ? 'rtl' : 'ltr')
    return geometry
  }
  const readCounts = async () =>
    (await context.request.get(origin + '/counts', { maxRedirects: 0 })).json()
  await page.goto(origin)
  assert.deepEqual(await readCounts(), counts)
  await hit('Recovery')
  await hit('Load posts')
  await picker.waitFor()
  await t.test('Owned posts only', async () => {
    await wait('for this account · 2')
    assert.deepEqual(await picker.locator('option').evaluateAll((list) => list.map((o) => o.value)), [
      '',
      '25',
      '26',
      '29',
      '30',
    ])
    assert.ok(await button('Scan comments').isDisabled())
  })
  for (const width of [320, 390])
    for (const lang of ['en', 'he']) {
      await t.test('Keyboard ' + lang.toUpperCase() + ' ' + width, async () => {
        const he = lang === 'he'
        await page.setViewportSize({ width, height: 844 })
        if (lang !== (await panel.getAttribute('lang'))) await hit(he ? 'עברית' : 'English')
        await button(he ? 'טעינת פוסטים' : 'Load posts').focus()
        await page.keyboard.press('Tab')
        const native = panel.getByRole('combobox', {
          name: he ? 'פוסט או ריל' : 'Post or Reel',
          exact: true,
        })
        assert.ok(await native.evaluate((el) => el === document.activeElement))
        await page.keyboard.press('Home')
        for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowDown')
        for (const id of ['29', '30']) {
          if (id === '30') await page.keyboard.press('ArrowDown')
          assert.equal(await native.inputValue(), id)
          assert.equal(await panel.locator('.historyPicker bdi').textContent(), captions[id])
          assert.equal(
            await native.evaluate((el) => el.selectedOptions[0].textContent),
            '2026-12-01 · ' + captions[id],
          )
          const accessible = (await native.ariaSnapshot())
            .split('\n')
            .find((line) => line.includes('[selected]'))
          assert.ok(accessible?.includes(captions[id].replace(/\s+/g, ' ')), accessible)
          const g = await viewport(width, lang, 'caption-' + id)
          assert.ok(g.lines > 1 && g.focus !== 'none', JSON.stringify(g))
          t.diagnostic(
            id + ' · ' + g.lines + ' lines · ' + g.width + 'px · overflow ' + g.panelOverflow + 'px',
          )
        }
        await page.keyboard.press('ArrowUp')
        assert.equal(await picker.inputValue(), '29')
        await page.keyboard.press('Tab')
        assert.ok(
          await button(he ? 'סריקת תגובות' : 'Scan comments').evaluate(
            (el) => el === document.activeElement,
          ),
        )
        await page.keyboard.press('Enter')
        await inspect.waitFor()
        await viewport(width, lang, 'clean')
        if (he) await hit('English')
        await state('1/1/0', '0/2/0')
        await picker.selectOption('')
        assert.equal(await panel.locator('table,.historyPicker bdi').count(), 0)
      })
    }
  if ((await panel.getAttribute('lang')) === 'he') await hit('English')
  await picker.selectOption('')
  await page.setViewportSize({ width: 1440, height: 1000 })
  const scan = async (id) => {
    await picker.selectOption(id)
    await hit('Scan comments')
  }
  await t.test('Nested reply', async () => {
    await scan('29')
    await inspect.waitFor()
    await wait('Reply rows read 4 · Instagram API count 9')
    await wait('DM window expired 2')
    await state('1/1/0', '0/2/0')
    await inspect.click()
    const rows = panel.locator('details p')
    assert.equal(await rows.count(), 2)
    assert.match(await rows.first().innerText(), /Public Already replied/)
    assert.match(await rows.last().innerText(), /Public Not evidenced/)
    await inspect.click()
  })
  for (const id of ['26', '30'])
    await t.test(id === '26' ? 'Comments permission' : 'Replies permission', async () => {
      await scan(id)
      await wait('Access denied or expired')
      await wait('More replies may exist.')
      await wait('Instagram API count ' + (id === '26' ? '91' : 'Unknown'))
      await wait('Partial')
      await state(id === '26' ? '1/—/1' : '0/—/1', id === '26' ? '0/—/2' : '0/—/1')
      assert.equal(await inspect.count(), 0)
      assert.equal(await button('Resume').count(), 0)
      await button('Start over').waitFor()
    })
  await t.test('Reload', async () => {
    await scan('25')
    await wait('Instagram limited')
    await wait('Unique top-level comments 648')
    await state('1/—/647', '0/—/648')
    await hit('Load posts')
    await button('Resume').waitFor()
    await page.reload()
    await wait('Previous scan lost. Coverage is incomplete.')
    assert.equal(await panel.locator('table').count(), 0)
    assert.equal(await button('Resume').count(), 0)
    await hit('Reload posts')
    await picker.waitFor()
  })
  await t.test('Resume and late receipt', async () => {
    await scan('25')
    await wait('Instagram limited')
    await hit('Resume')
    await wait('page timed out')
    await state('1/—/1801', '0/—/1802')
    await hit('Resume')
    await inspect.waitFor()
    await wait('Top-level rows scanned 1804 · Unique top-level comments 1802 · Duplicates 2')
    await wait('Reply rows read 5 · Instagram API count 1943')
    await wait('Never assume a request is unanswered or eligible.')
    await state('2/1798/2', '600/1199/3')
    await inspect.click()
    const rows = panel.locator('details p')
    for (let n = 1; n <= 91; n++) {
      if (n > 1) await hit('Next')
      assert.equal(await rows.count(), n === 91 ? 2 : 20)
      assert.ok(
        (await inspect.innerText()).includes(
          (n - 1) * 20 + 1 + '–' + Math.min(n * 20, 1802) + ' / 1802',
        ),
      )
      if (n === 86)
        assert.match(await rows.first().innerText(), /Map 1701[\s\S]+DM Unknown · Unknown author/)
    }
    assert.ok(await button('Next').isDisabled())
    assert.match(await rows.last().innerText(), /Map 1802[\s\S]+DM Already replied/)
    for (const width of [320, 390, 1440]) {
      await viewport(width, 'en', 'last')
      await hit('עברית')
      await viewport(width, 'he', 'last')
      await hit('English')
    }
    await hit('Previous')
    assert.match(await inspect.innerText(), /1781–1800/)
  })
  await t.test('Read-only', async () => {
    assert.deepEqual(blocked, [])
    assert.deepEqual(errors, [])
    assert.deepEqual(await fixture.before(), fixture.initial)
    const result = await readCounts()
    assert.deepEqual(result, counts)
    t.diagnostic('Chromium ' + browser.version() + ' ' + JSON.stringify(result))
  })
})
