// Røgtest: klikker appens vigtigste skærme igennem i en telefonstørrelse og fejler,
// hvis en skærm går ned (fx hvid skærm), viser en fejl eller mangler sit indhold.
// Kør: E2E_URL=http://localhost:8081 node e2e/smoke.mjs   (efter node e2e/setup.mjs)
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Playwright installeres kun til testen (ikke en del af appen)
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const U = (process.env.E2E_URL || 'http://localhost:8081').replace(/\/$/, '');
const creds = JSON.parse(fs.readFileSync(new URL('./.creds.json', import.meta.url), 'utf8'));
const shots = new URL('./screens/', import.meta.url);
fs.mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1, geolocation: { latitude: 57.048, longitude: 9.919 }, permissions: ['geolocation'] });
const page = await ctx.newPage();
const errors = [];
const failures = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  // Reacts egne advarsler om hooks og nedbrud tæller som fejl
  if (m.type() === 'error' && /hooks|Rendered (more|fewer)|Maximum update depth|is not a function|Cannot read properties|undefined is not/i.test(m.text())) errors.push(m.text().slice(0, 300));
});

let step = 0;
async function check(name, fn) {
  step++;
  const before = errors.length;
  try {
    await fn();
    await page.waitForTimeout(600);
    // Hvid skærm: næsten ingen tekst på siden
    const text = await page.evaluate(() => document.body.innerText.trim().length);
    if (text < 15) throw new Error('skærmen er tom (hvid skærm?)');
    if (errors.length > before) throw new Error(errors.slice(before).join(' | '));
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.message.split('\n')[0]}`);
    console.log(`✗ ${name}: ${e.message.split('\n')[0]}`);
    await page.screenshot({ path: new URL(`${String(step).padStart(2, '0')}-${name.replace(/[^a-z0-9æøå]+/gi, '-')}.png`, shots).pathname }).catch(() => {});
  }
}
const see = (text) => page.getByText(text, { exact: false }).first().waitFor({ timeout: 10000 });
const go = async (path) => {
  // Skift side inde i appen (som et tryk), ikke en ny indlæsning
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForTimeout(1500);
};
const tab = (name) => page.getByRole('button', { name, exact: true }).or(page.getByRole('tab', { name, exact: true })).first();

await check('Log ind', async () => {
  await page.goto(U + '/log-ind');
  await page.getByLabel('E-mail', { exact: true }).fill(creds.email, { timeout: 20000 });
  await page.getByLabel('Adgangskode', { exact: true }).fill(creds.password);
  await page.getByRole('button', { name: 'Log ind' }).click();
  // Ny bruger: spring velkomsten over
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(1500);
    const skip = page.getByText(/^(Spring over|Videre|Kom i gang|Fortsæt)$/).first();
    if (!(await skip.count())) break;
    await skip.click();
  }
  await see('Hej fra Bo');
});
await check('Hjem: Sider', async () => {
  const sw = page.getByRole('tablist', { name: 'Vis opslag fra' });
  await sw.getByRole('tab', { name: 'Sider' }).click();
  await page.waitForTimeout(1000);
  await sw.getByRole('tab', { name: 'Feed' }).click();
});
await check('Kommentarer på et opslag', async () => {
  await go(`/opslag/${creds.postId}?kommentarer=1`);
  await see('Fedt!');
});
await check('Mere-menuen', async () => {
  await go('/');
  await tab('Mere').click();
  await see('Begivenheder');
});
await check('Menuen lukker ved fanetryk', async () => {
  await tab('Offentlig debat').click();
  await see('Skal vi have flere cykelstier?');
  if (await page.getByLabel('Luk Mere').count()) throw new Error('menuen er stadig åben');
});
await check('Rediger interesser fra debatten', async () => {
  await page.getByRole('button', { name: 'Rediger interesser' }).first().click();
  await see('Dine interesser');
  // Luk arket ved at trykke på baggrunden over det
  await page.mouse.click(195, 20);
  await page.waitForTimeout(800);
  if (await page.getByText('Dine interesser').count()) throw new Error('arket lukkede ikke');
});
await check('Kategori fra et debatindlæg', async () => {
  await go('/debat');
  await see('Skal vi have flere cykelstier?');
  await page.getByRole('link', { name: 'Se opslag i kategorien Klima' }).first().click();
  await see('Opslag i kategorien Klima');
  await page.getByRole('button', { name: 'Tilbage' }).first().click();
  await page.waitForTimeout(1000);
  if (!page.url().includes('/debat')) throw new Error(`tilbage gik til ${page.url()}`);
  await see('Skal vi have flere cykelstier?');
});
await check('Debat: Følger', async () => {
  await go('/debat');
  // Kun knapperne i debattens eget skift (startsiden har også en "Interesser")
  const sw = page.getByRole('tablist', { name: 'Vis debat fra' });
  await sw.getByRole('tab', { name: 'Følger' }).click();
  await see('Skal vi have flere cykelstier?');
  await sw.getByRole('tab', { name: 'Interesser' }).click();
});
await check('Flicks', async () => {
  await go('/flicks');
  // Samme skift som resten af appen
  const sw = page.getByRole('tablist', { name: 'Vælg feed' });
  await sw.getByRole('tab', { name: 'Følger' }).click();
  await sw.getByRole('tab', { name: 'Interesser' }).click();
});
await check('Profil', async () => {
  await go('/profil');
  await see('Test Testesen');
});
await check('Følgere', async () => {
  await go('/forbindelser');
  await see('Bo Bruger');
});
await check('Opret opslag', async () => {
  await go('/opret');
  await see('Nyt opslag');
});
await check('Nyt moment', async () => {
  await go('/ny-moment');
  await see('Nyt moment');
});
await check('Del som moment (editor)', async () => {
  await go(`/ny-moment?opslag=${creds.postId}`);
  await see('Del moment');
});
await check('Beskeder', async () => {
  await go('/beskeder');
  await see('Bo Bruger');
});
await check('Samtale', async () => {
  await go(`/samtale/${creds.conversationId}`);
  await see('Hej Test!');
});
await check('Notifikationer', async () => {
  await go('/notifikationer');
  await see('Notifikationer');
});
await check('Søg', async () => {
  await go('/soeg');
  await page.locator('input').first().fill('Bo');
  await see('Bo Bruger');
});
await check('Torvet', async () => {
  await go('/torvet');
  await see('Torvet');
});
await check('Indstillinger', async () => {
  await go('/indstillinger');
  await see('Notifikationer');
});
await check('Moderation (moderator)', async () => {
  await go('/indstillinger/moderation');
  await see('Anmeldt testopslag');
  await see('Skjul opslaget');
});
await check('Slet konto spørger først', async () => {
  await go('/indstillinger/privatliv');
  await page.getByRole('button', { name: 'Slet konto' }).last().click();
  await see('Slet din konto?');
  await see('Skriv dit brugernavn');
  await page.mouse.click(195, 20);
});
await check('Skift til siden (menuen)', async () => {
  await go('/');
  await tab('Mere').click();
  await page.getByRole('radio', { name: /Testsiden/ }).click();
  await page.waitForTimeout(800);
  await see('Se sidens profil');
  await page.keyboard.press('Escape');
});
await check('Hjem som side', async () => {
  await go('/profil');
  await go('/');
  // Siden er sin egen aktør: dens eget feed, aldrig personens (Bos opslag hører til personens netværk)
  await see('Første opslag fra siden');
  if (await page.getByText('Hej fra Bo').filter({ visible: true }).count()) throw new Error('personens feed vises som side');
  // Som side er der ét samlet feed og intet valg mellem Feed og Sider
  if (await page.getByRole('tablist', { name: 'Vis opslag fra' }).filter({ visible: true }).count()) throw new Error('Feed/Sider-valget vises som side');
});
await check('Mere-menuen som side', async () => {
  await tab('Mere').click();
  await see('Begivenheder');
  await see('Gemt');
  if (await page.getByText('Udvid cirkel').filter({ visible: true }).count()) throw new Error('personlige genveje vises som side');
  await tab('Mere').click();
  await page.waitForTimeout(600);
});
await check('Profil som side', async () => {
  await go('/profil');
  await see('Testsiden');
  await see('Rediger side');
});
await check('Sidens følgere og følger', async () => {
  // Tallene på sideprofilen åbner listerne
  await page.getByRole('link', { name: /Følger\. Se listen$/ }).filter({ visible: true }).first().click();
  await page.getByRole('tablist', { name: 'Vis' }).waitFor({ timeout: 10000 });
  await see('Testsiden følger ingen endnu');
  await page.getByRole('tablist', { name: 'Vis' }).getByRole('tab', { name: 'Følgere' }).click();
  await page.goBack();
  await page.waitForTimeout(800);
});
await check('Debat som side', async () => {
  // En side uden interesser ser ikke hele debatten, men en opfordring til at vælge interesser
  await go('/debat');
  await see('Siden har ingen interesser endnu');
  if (await page.getByText('Skal vi have flere cykelstier?').filter({ visible: true }).count()) throw new Error('siden ser hele debatten');
});
await check('Torvet som side', async () => {
  await go('/torvet');
  await see('Torvet er for personer');
});
await check('Indstillinger som side', async () => {
  await go('/indstillinger');
  await see('Roller og adgang');
});
await check('Skift tilbage til personlig profil', async () => {
  await go('/torvet');
  await page.getByRole('button', { name: /Skift til Test/ }).click();
  await see('Sælg noget');
});

await check('Udseende: mørk og tilbage til lys', async () => {
  await go('/indstillinger/udseende');
  await page.getByRole('radio', { name: 'Mørk' }).click();
  // Appen genindlæses med de mørke farver
  await page.waitForTimeout(4000);
  await see('Udseende');
  const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (dark !== 'rgb(0, 0, 0)') throw new Error(`baggrunden er ikke sort (${dark})`);
  await page.getByRole('radio', { name: 'Lys' }).click();
  await page.waitForTimeout(4000);
  await see('Udseende');
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (light === 'rgb(0, 0, 0)') throw new Error('baggrunden blev ikke lys igen');
});

await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} af ${step} trin fejlede:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`\nAlle ${step} trin bestået`);
