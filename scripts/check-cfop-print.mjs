// From the project root after npm run build: node scripts/check-cfop-print.mjs
// Uses an available Playwright installation (PLAYWRIGHT_MODULE may point to its
// index.mjs) and Chromium (CHROMIUM_PATH optionally selects an existing binary).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { preview } from 'vite';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const sample = [
    '|0000|020|0|01042026|30042026|IMPRESSAO SINTETICA|00000000000191||SP||3550308|||A|1|',
    '|C100|0|1|P|55|00|1|701||02042026|02042026|1246,56|',
    '|C190|000|1556|0|12,00|0,00|0,00|0|0|0|0||',
    '|C190|000|1102|18|1234,56|1000,00|180,00|0|0|0|0||',
    '|C100|1|0|P|55|00|1|702||02042026|02042026|75,00|',
    '|C190|000|5102|0|75,00|0,00|0,00|0|0|0|0||',
    '|9999|7|',
  ].join('\r\n');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/samples/sample_sped.txt') return route.fulfill({ contentType: 'text/plain', body: sample });
    return route.continue();
  });
  // Snapshot what the browser sees at the native print call. Works whether the
  // implementation creates the frame on demand or when the modal opens.
  await page.addInitScript(() => {
    window.print = () => {
      window.top.__printCapture = {
        text: document.body.innerText,
        groups: Array.from(document.querySelectorAll('tbody'), t =>
          Array.from(t.rows, r => Array.from(r.cells, c => c.textContent))),
      };
      window.dispatchEvent(new Event('afterprint'));
    };
  });
  await page.goto(origin);
  await page.getByText('IMPRESSAO SINTETICA', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Exportar', exact: true }).click();
  await page.getByRole('button', { name: 'Relatório PDF', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Prévia do relatório fiscal' });
  const previewArea = dialog.locator('#printable-report');
  const click = name => dialog.getByRole('button', { name, exact: true }).click();

  async function capturePrint() {
    const previewBefore = await previewArea.innerText();
    await page.evaluate(() => { window.__printCapture = null; });
    await click('Imprimir');
    await page.waitForFunction(() => window.__printCapture !== null);
    const output = await page.evaluate(() => window.__printCapture);
    assert.equal(await previewArea.innerText(), previewBefore);
    return output;
  }

  assert.equal(await previewArea.locator('table').count(), 0);
  const first = await capturePrint();
  assert.match(first.text, /CFOPs Incluídos: 2/);
  assert.deepEqual(first.groups, [
    [['1102', 'C190', '701', 'R$ 1,234.56', 'R$ 1,000.00', '18.0%', 'R$ 180.00']],
    [['1556', 'C190', '701', 'R$ 12.00', 'R$ 0.00', '0.0%', 'R$ 0.00']],
  ]);
  await dialog.getByTitle('Próxima página').click();
  assert.deepEqual(await capturePrint(), first);
  await click('Ver Todas');
  assert.deepEqual(await capturePrint(), first);
  await click('R$ 1.234,56');
  await click('Todas (3 CFOPs)');
  const all = await capturePrint();
  assert.deepEqual(all.groups.map(g => g[0][0]), ['1102', '1556', '5102']);
  assert.equal(all.groups[0][0][3], 'R$ 1.234,56');
  assert.match(all.text, /Valor Total: R\$ 1\.321,56/);
  await click('Saídas (1 CFOPs)');
  const onlySales = await capturePrint();
  assert.deepEqual(onlySales.groups.map(g => g[0].slice(0, 4)), [['5102', 'C190', '702', 'R$ 75,00']]);
  await click('Entradas (2 CFOPs)');
  const [download] = await Promise.all([page.waitForEvent('download'), click('Baixar PDF')]);
  const loading = getDocument({ data: new Uint8Array(await readFile(await download.path())), useSystemFonts: true });
  const pdf = await loading.promise;
  try {
    assert.equal(pdf.numPages, 3);
    for (const [index, pattern] of [/CFOPs Incluídos: 2/, /CFOP 1102.+R\$ 1\.234,56/, /CFOP 1556.+R\$ 12,00/].entries()) {
      const content = await (await pdf.getPage(index + 1)).getTextContent();
      assert.match(content.items.map(item => item.str).join(' '), pattern);
    }
  } finally { await loading.destroy(); }
  await click('Apuração geral');
  const general = await capturePrint();
  assert.match(general.text, /Relatório Demonstrativo de Apuração Fiscal/i);
  assert.equal(general.groups.length, 2);
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  assert.equal(await page.locator('#sped-print-frame').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: impressão da capa, página única e Ver Todas; operações, formato, ordem e valores; PDF de 3 páginas e apuração geral.');
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
