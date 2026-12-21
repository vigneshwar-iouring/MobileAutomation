/**
 * Morning Sanity Check — Globe Capital
 *
 * Three independent suites, each starting from a cleared app and a fresh login (run them
 * at their own time slot, one at a time, with --mochaOpts.grep):
 *
 *   BOD Sanity Check (Monday - Friday)    
 *   Pre-Market, 08:20                                      TC 1-10
 *   Index Streaming Check   (09:00)                        TC 1-7
 *   Symbols Streaming Check (09:15)                        TC 1-5
 *
 * Mocha/WDIO style (WDIO globals + the pages/<Category>/ page objects) - run via wdio, never node:
 *
 *   npm run sanity:bod
 *   npm run sanity:index
 *   npm run sanity:symbols
 * or directly:
 *   npx wdio run ./config/wdio.android.conf.js --spec ./MorningSanityCheck/Sanity.test.js --mochaOpts.grep "BOD Sanity"
 *
 * Read-only: nothing here places an order, submits Withdraw/Add Funds, or creates an alert.
 */

const { expect } = require('chai');
const { APP_PACKAGE } = require('../config/app.config');
const loginPage = require('../pages/Login/LoginPage');
const otpPage = require('../pages/Login/OTPPage');
const enableSecurePage = require('../pages/Login/EnableSecurePage');
const biometricPage = require('../pages/Login/BiometricSetupPage');
const watchlistPage = require('../pages/Watchlist/WatchlistPage');
const marketsPage = require('../pages/Markets/MarketsPage');
const quotePage = require('../pages/Quote/QuotePage');
const basketPage = require('../pages/Orders/BasketPage');
const fundsPage = require('../pages/Funds/FundsPage');
const newsPage = require('../pages/News/NewsPage');
const alertsPage = require('../pages/Alerts/AlertsPage');
const nxtOptionPage = require('../pages/NxtOption/NxtOptionPage');
const testData = require('../data/testData');
const { getLatestUid, fetchLatestOtp } = require('../utils/gmailOtpHelper');
const { clearAndLaunch, dumpScreen, handlePermissionDialog } = require('../utils/helpers');

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

// Skips the whole suite unless the current IST time is within SANITY_WINDOW_MINUTES after the
// time configured in MorningSanityCheck/.env (Mon-Fri). Disabled with SANITY_ENFORCE_SCHEDULE=0.
function skipUnlessScheduled(ctx, envKey, fallback) {
    if (process.env.SANITY_ENFORCE_SCHEDULE === '0') return;
    const [h, m] = (process.env[envKey] || fallback).split(':').map(Number);
    const win = Number(process.env.SANITY_WINDOW_MINUTES || 10);
    const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day = ist.getDay();
    const diff = ist.getHours() * 60 + ist.getMinutes() - (h * 60 + m);
    if (day === 0 || day === 6 || diff < 0 || diff > win) {
        console.log(`  ⏭  Not scheduled now (${envKey}=${h}:${String(m).padStart(2, '0')} IST, window ${win} min) - skipping suite`);
        ctx.skip();
    }
}

const RISK_SEL = {
    heading: '//*[contains(@content-desc,"SEBI presents Samajh Se Investing Simple") or contains(@content-desc,"SEBI PRESENTS SAMAJH SE INVESTING SIMPLE") or contains(@text,"SEBI presents Samajh Se Investing Simple") or contains(@text,"SEBI PRESENTS SAMAJH SE INVESTING SIMPLE")]',
    acceptBtn: '//*[contains(@content-desc,"I Understand") or contains(@text,"I Understand")]',
};

const WL_SEL = {
    allTabs: '//android.view.View[contains(@content-desc,"Tab ") and contains(@content-desc," of ")]',
};

// Markets -> Commodity/Currency movers list. Each row is one content-desc ending "...or swipe
// right for next category"; the index ticker banner above it also says "Double tap to view" /
// "Last traded price" but ends "...for more options", so "next category" excludes it.
const MARKET_SEL = {
    moversRow: '//*[contains(@content-desc,"Double tap to view") and contains(@content-desc,"Last traded price") and contains(@content-desc,"next category")]',
};

// ── Shared helpers ──────────────────────────────────────────────────────────────

async function assertOrDump(ok, dumpLabel, message) {
    if (!ok) await dumpScreen(dumpLabel);
    expect(ok, message).to.be.true;
    console.log(`  ✓  ${message}`);
}

async function safeBack() {
    try { await driver.back(); } catch { }
}

async function handleBiometricIfNeeded(timeoutMs = 15000) {
    if (!await biometricPage.isLoaded(timeoutMs)) return false;
    if (!await biometricPage.handleBiometricAuth(testData.devicePin)) {
        await biometricPage.enterPin(testData.devicePin);
    }
    await browser.pause(1500);
    return true;
}

// Fetches the OTP mail that arrived after `sinceUid` and types it in (the app clicks Verify OTP
// itself). One resend-and-retry if the mail is late or the OTP is rejected.
async function submitOtp(label, sinceUid) {
    let otp;
    try {
        otp = await fetchLatestOtp(sinceUid, 'One time password', 90000);
    } catch (err) {
        console.log(`  ⚠️  ${label} email not received in time (${err.message}) - requesting resend...`);
        const resendUid = await getLatestUid();
        await otpPage.tapResend();
        await browser.pause(1500);
        otp = await fetchLatestOtp(resendUid, 'One time password', 90000);
    }
    console.log(`  📧 Fetched ${label}`);
    await otpPage.enterOTP(otp);
    if (await otpPage.waitForNavigation(120000)) return;

    console.log(`  ❌ ${label} was rejected - requesting resend...`);
    const resendUid = await getLatestUid();
    await otpPage.tapResend();
    await browser.pause(1500);
    await otpPage.enterOTP(await fetchLatestOtp(resendUid, 'One time password', 90000));
    if (!(await otpPage.waitForNavigation(120000))) throw new Error(`${label} was rejected even after resend`);
}

// Precondition shared by all three suites: wipe the app data and land on a clean Login screen.
async function clearAppData() {
    await clearAndLaunch();
    if (!await loginPage.waitForLoginScreen(30000)) {
        await dumpScreen('login screen not found after clearing app data');
        throw new Error('Login screen did not appear within 30 s of clearing the app data');
    }
}

// TC 1 of every suite: full login (credentials -> OTP -> Enable Globe Secure -> OTP -> device PIN
// -> Risk Disclosure) ending on the Watchlist screen.
async function loginToApp() {
    await handlePermissionDialog();
    await loginPage.enterLoginId(testData.validUser.id);
    await loginPage.enterPassword(testData.validUser.password);
    // Snapshot the inbox right before LOGIN triggers the OTP mail so an older mail is never used.
    const firstSince = await getLatestUid();
    await loginPage.tapLogin();

    await assertOrDump(await otpPage.isLoaded(35000), 'login: OTP screen not found', 'OTP screen should appear after LOGIN');
    await submitOtp('FIRST OTP', firstSince);

    // After clearing app data the Enable Globe Secure step is expected; tolerate builds that skip it.
    if (await enableSecurePage.isLoaded(10000)) {
        const secondSince = await getLatestUid();
        await enableSecurePage.tapEnableNow();
        await assertOrDump(await otpPage.isLoaded(20000), 'login: second OTP screen not found', 'Second OTP screen should appear after ENABLE NOW');
        await submitOtp('SECOND OTP', secondSince);
        await browser.pause(500);
    } else {
        console.log('  ℹ  Enable Globe Secure screen not shown - continuing');
    }

    console.log(`  ℹ  Device PIN / biometric screen handled: ${await handleBiometricIfNeeded(15000)}`);

    await browser.pause(2000);
    const onRisk = await loginPage.isDisplayed(RISK_SEL.heading, 10000);
    if (!onRisk) await dumpScreen('login: Risk Disclosure popup not matched');
    // Accept before asserting so a missing heading can't leave the popup blocking the Watchlist.
    const accepted = await loginPage.findAndTap(RISK_SEL.acceptBtn, onRisk ? 5000 : 3000);
    if (accepted) await browser.pause(1000);
    expect(onRisk, 'Risk Disclosure popup should appear after login').to.be.true;
    console.log('  ✓  Risk Disclosure popup shown');
    await assertOrDump(accepted, 'login: "I Understand" not found', 'Should be able to tap "I Understand" on the Risk Disclosure popup');
}

function logOutcome(ctx) {
    if (!ctx.currentTest) return;
    const t = ctx.currentTest;
    if (t.state === 'passed') console.log(`  ✅ ${t.title} — PASS`);
    else if (t.state === 'failed') console.log(`  ❌ ${t.title} — FAIL`);
    else if (t.isPending()) console.log(`  ⏭  ${t.title} — skipped`);
}

// ── BOD helpers ─────────────────────────────────────────────────────────────────

// Taps every watchlist tab by position/content-desc pattern (names differ per client ID),
// scrolling the tab strip by taps until all have been seen.
async function tapAllWatchlistTabs() {
    await watchlistPage.scrollToFirstTab();
    const seen = new Set();
    for (let scroll = 0; scroll < 8; scroll++) {
        // Rapid tab taps can trigger the app's ANR dialog on this hardware - clear it between taps.
        await watchlistPage._dismissANRIfPresent();
        for (const tabEl of await $$(WL_SEL.allTabs)) {
            let desc;
            try { desc = await tabEl.getAttribute('content-desc'); } catch { continue; }
            const name = desc.split(/\n|&#10;/)[0].trim();
            if (seen.has(name)) continue;
            try {
                await tabEl.click();
                await browser.pause(300);
                console.log(`  ℹ  Tapped watchlist: "${name}"`);
                seen.add(name);
            } catch { }
        }
        await watchlistPage._dismissANRIfPresent();
        if (seen.size >= await watchlistPage.getTotalTabCount()) break;
        await watchlistPage._swipeTabStrip('right');
    }
    await watchlistPage.scrollToFirstTab();
    console.log(`  ℹ  Watchlists tapped (${seen.size}): ${[...seen].join(', ')}`);
    return seen.size;
}

// Taps one bottom-nav tab, confirms it leaves Watchlist, then returns to Watchlist.
async function verifyNavSwitch(name, tapFn) {
    let switched = false;
    for (let attempt = 0; attempt < 2 && !switched; attempt++) {
        try { await tapFn(); switched = true; } catch (e) {
            console.log(`  ⚠  ${name} tap attempt ${attempt + 1} failed: ${e.message}`);
            await browser.pause(800);
        }
    }
    await assertOrDump(switched, `could not tap ${name} tab`, `${name} bottom nav tab should be tappable`);
    await browser.pause(800);
    console.log(`  ℹ  ${name}: navigated away from Watchlist = ${!(await watchlistPage.isLoaded(2000))}`);

    await watchlistPage.tapNavWatchlist();
    await assertOrDump(await watchlistPage.isLoaded(8000), `did not return to Watchlist after ${name}`, `Should return to Watchlist after switching to ${name}`);
}

const NXT_SCREENS = {
    'Strategy Builder': { tap: () => nxtOptionPage.tapStrategyBuilder(), loaded: t => nxtOptionPage.isStrategyBuilderLoaded(t) },
    'IV Analysis': { tap: () => nxtOptionPage.tapIvAnalysis(), loaded: t => nxtOptionPage.isIvAnalysisLoaded(t) },
    'OI Analysis': { tap: () => nxtOptionPage.tapOiAnalysis(), loaded: t => nxtOptionPage.isOiAnalysisLoaded(t) },
};

async function openNxtOptionScreen(screen) {
    await watchlistPage.goToWatchlist();
    await assertOrDump(await nxtOptionPage.openNxtOptionMenu(), `${screen}: NxtOption dropdown did not expand`, 'Tapping NxtOption in the hamburger menu should reveal its sub-menu');
    const tapped = await NXT_SCREENS[screen].tap();
    await assertOrDump(tapped, `could not tap ${screen}`, `${screen} should be tappable from the NxtOption dropdown`);
    await browser.pause(800);
    await assertOrDump(await NXT_SCREENS[screen].loaded(8000), `${screen} screen did not load`, `${screen} screen should load`);
}

async function backToWatchlistFromNxtOption(screen) {
    await nxtOptionPage.goBack();
    await browser.pause(800);
    await watchlistPage.goToWatchlist();
    console.log(`  ℹ  Back on Watchlist after ${screen}: ${await watchlistPage.isLoaded(5000)}`);
}

// Fails on a loader that never clears, an error message, or a screen with nothing but its own
// header/tabs (`tabLabels`). No pixel check of the chart itself: pre-market charts can
// legitimately be sparse, so this only catches a broken/blocked screen.
async function assertNxtOptionHealthy(what, tabLabels = []) {
    const health = await nxtOptionPage.getScreenHealth({ ignore: tabLabels, timeout: 20000 });
    console.log(`  ℹ  ${what}: loader ${health.stillLoading ? 'still showing after 20s' : `cleared in ${health.loadMs}ms`} | errors: ${health.errors.join(' | ') || 'none'} | content items: ${health.content.length}`);
    if (health.stillLoading || health.errors.length || !health.content.length) {
        await nxtOptionPage.takeScreenshot(`sanity-${what.replace(/\W+/g, '_')}`);
        await nxtOptionPage.dumpPageSource(`sanity-${what.replace(/\W+/g, '_').toLowerCase()}`);
    }
    await assertOrDump(!health.stillLoading, `${what} — infinite loading`, `${what} should finish loading within 20s`);
    await assertOrDump(health.errors.length === 0, `${what} — error shown`, `${what} should show no error — got: ${health.errors.join(' | ')}`);
    await assertOrDump(health.content.length > 0, `${what} — no data rendered`, `${what} should display data`);
}

// ── Streaming helpers ───────────────────────────────────────────────────────────

// Lands on the Markets screen from wherever the previous step left the app.
async function ensureOnMarkets() {
    for (let i = 0; i < 6; i++) {
        if (await marketsPage.isLoaded(1500)) return true;
        if (await marketsPage.isGlobalSearchOpen(500)) { await safeBack(); await browser.pause(600); continue; }
        // Bottom nav is visible on Watchlist/Orders/etc. but not on a Quote or the search screen.
        if (await marketsPage.isNavTabVisible(1000)) {
            await marketsPage.goToMarkets();
            if (await marketsPage.isLoaded(3000)) return true;
        }
        await safeBack();
        await browser.pause(600);
    }
    return marketsPage.isLoaded(3000);
}

// "Quote header" as the app announces it: "Stock X, NSE. Last traded price 6.72. Change -0.04.
// Change percentage -0.59 percent." - empty values while no data has streamed in yet.
function parseHeader(src) {
    const m = src.match(/content-desc="((?:Stock|Index|Currency|Commodity|Future|Option)[^"]*?Last traded price[^"]*)"/i);
    if (!m) return null;
    const desc = m[1];
    const v = re => ((desc.match(re) || [])[1] || '').trim();
    return {
        ltp: v(/Last traded price\s*(-?[\d,]+(?:\.\d+)?)?\s*\./i),
        change: v(/\bChange\s*(-?[\d,]+(?:\.\d+)?)?\s*\.\s*Change percentage/i),
        pct: v(/Change percentage\s*(-?[\d,]+(?:\.\d+)?)?\s*percent/i),
    };
}

// Market depth + totals as one comparable string: the bid/ask price/orders/qty grid is a run of
// purely numeric content-descs, the totals read "Total Buy Qty. 22,68,208., Displays ...".
function parseDepth(src) {
    const descs = [...src.matchAll(/content-desc="([^"]*)"/g)].map(m => m[1].trim());
    const grid = descs.filter(d => /^[\d,.]+$/.test(d)).join(',');
    const totals = descs.filter(d => /^(Total Buy Qty|Total Sell Qty|Volume|Average traded price)\./.test(d))
        .map(d => d.split(/\.,\s*Displays/)[0]).join(' | ');
    return { grid, totals };
}

async function readQuote() {
    const src = await driver.getPageSource();
    return { header: parseHeader(src) || { ltp: '', change: '', pct: '' }, depth: parseDepth(src) };
}

// Watches the expanded Quote for `seconds`, sampling every ~2s, and records the distinct values
// each field takes. Strict mode (default) passes only if the LTP moved; lenient mode (MCX/CDS,
// thin liquidity) passes if ANY of LTP / change / change % (/ depth & totals when `depth`) moved
// and names the field(s) that did.
async function verifyStreaming(label, name, { seconds, lenient = false, depth = false }) {
    // Values can take a moment to arrive after the Quote opens - wait for a non-empty LTP first.
    let first = await readQuote();
    await quotePage.pollUntil(async () => { first = await readQuote(); return !!first.header.ltp; }, 10000, 1000);
    console.log(`  ℹ  ${name} @ start — LTP: ${first.header.ltp || '(empty)'} | Change: ${first.header.change || '(empty)'} | Change %: ${first.header.pct || '(empty)'}`);
    if (depth) console.log(`  ℹ  ${name} @ start — Totals: ${first.depth.totals || '(none)'}`);
    await assertOrDump(!!first.header.ltp, `${label}: no LTP for ${name}`, `${name} should show a Last traded price`);
    await assertOrDump(!!first.header.change, `${label}: no change value for ${name}`, `${name} should show a Change value`);
    await assertOrDump(!!first.header.pct, `${label}: no change % for ${name}`, `${name} should show a Change percentage`);

    const seen = { LTP: new Set([first.header.ltp]), Change: new Set([first.header.change]), 'Change %': new Set([first.header.pct]) };
    if (depth) { seen['Market depth'] = new Set([first.depth.grid]); seen['Total qty/volume'] = new Set([first.depth.totals]); }
    const record = s => {
        seen.LTP.add(s.header.ltp); seen.Change.add(s.header.change); seen['Change %'].add(s.header.pct);
        if (depth) { seen['Market depth'].add(s.depth.grid); seen['Total qty/volume'].add(s.depth.totals); }
    };

    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
        await browser.pause(2000);
        record(await readQuote());
    }

    const changed = Object.entries(seen).filter(([, set]) => set.size > 1).map(([k]) => k);
    const fmt = k => (k === 'Market depth' || k === 'Total qty/volume') ? `${k} updated` : `${k}: ${[...seen[k]].join(' → ')}`;
    console.log(`  ℹ  ${name} — watched ${seconds}s. Changed: ${changed.length ? changed.map(fmt).join(' | ') : 'none'}`);
    const stable = Object.keys(seen).filter(k => !changed.includes(k));
    if (stable.length) console.log(`  ℹ  ${name} — unchanged: ${stable.join(', ')}`);

    const ok = lenient ? changed.length > 0 : changed.includes('LTP');
    await assertOrDump(ok, `${label}: ${name} values did not change in ${seconds}s`,
        lenient ? `At least one ${name} value should change within ${seconds}s (changed: ${changed.join(', ') || 'none'})`
            : `${name} LTP should change within ${seconds}s (changed: ${changed.join(', ') || 'none'})`);
}

// Opens the chart from the Quote, confirms it loaded, then returns to the Quote.
async function verifyChart(label, name) {
    let present = await quotePage.isViewChartButtonPresent();
    if (!present) { await quotePage.scrollToTop(); present = await quotePage.isViewChartButtonPresent(); }
    await assertOrDump(present, `${label}: View Chart not found for ${name}`, 'View Chart button should be displayed on the Quote screen');
    await assertOrDump(await quotePage.tapViewChartButton(), `${label}: could not tap View Chart`, 'View Chart should be tappable');
    const open = await quotePage.isChartOpen(8000);
    console.log(`  ℹ  ${name} chart opened: ${open}`);
    await assertOrDump(open, `${label}: chart did not open for ${name}`, 'Chart screen should open after tapping View Chart');
    await browser.pause(2000);
    await driver.back();
    await browser.pause(1000);
}

// Search -> `position`-th result -> expanded Quote -> streaming check -> chart -> back to Markets.
async function checkSearchedSymbolStreaming(label, query, position, opts) {
    await assertOrDump(await ensureOnMarkets(), `${label}: not on Markets`, 'Should be on the Markets screen');
    await assertOrDump(await marketsPage.openGlobalSearch(), `${label}: global search did not open`, 'Tapping the Markets search bar should open the search screen');
    const typed = await marketsPage.typeInGlobalSearch(query);
    console.log(`  ℹ  Typed "${query}" in search: ${typed}`);

    const results = await marketsPage.getGlobalSearchResults(query);
    console.log(`  ℹ  "${query}" results: ${results.slice(0, 5).map(r => r.symbol).join(', ') || 'none'}`);
    const symbol = await marketsPage.tapGlobalSearchResult(results, position);
    await assertOrDump(!!symbol, `${label}: no result #${position} for "${query}"`, `Search "${query}" should list result #${position}`);
    console.log(`  ℹ  Tapped result #${position}: ${symbol}`);
    await browser.pause(1000);

    await assertOrDump(await quotePage.isLoaded(8000), `${label}: Quote did not open for ${symbol}`, 'Quote screen should open after tapping the result');
    const { expanded, method } = await quotePage.expandBottomQuotePanel();
    console.log(`  ℹ  Quote expanded: ${expanded} (${method})`);
    await assertOrDump(expanded, `${label}: Quote did not expand`, 'Swiping up on the Quote screen should expand it');

    await verifyStreaming(label, symbol, opts);
    await verifyChart(label, symbol);
}

async function getMoversRows() {
    const rows = await $$(MARKET_SEL.moversRow);
    // The "Trending <X> Options" section below the list has look-alike rows - only count rows above it.
    const header = await $('//*[starts-with(@content-desc,"Trending ")]');
    if (!(await header.isExisting())) return rows;
    const headerY = (await header.getLocation()).y;
    const above = [];
    for (const row of rows) if ((await row.getLocation()).y < headerY) above.push(row);
    return above;
}

// ════════════════════════════════════════════════════════════════════════════════
// Pre-Market 08:20
// ════════════════════════════════════════════════════════════════════════════════
describe('Pre-Market 08:20', () => {
    afterEach(function () { logOutcome(this); });

    before(async function () {
        this.timeout(120000);
        skipUnlessScheduled(this, 'SANITY_PREMARKET_TIME', '08:20');
        await clearAppData(); // Precondition: clear the app data
    });

    it('TC 1: Login to the app', async function () {
        this.timeout(420000);
        await loginToApp();
    });

    it('TC 2: App lands on Watchlist - click on every tab in the watchlist', async function () {
        this.timeout(90000);
        await assertOrDump(await watchlistPage.isLoaded(20000), 'TC 2: Watchlist not shown', 'App should land on the Watchlist screen after login');
        const tapped = await tapAllWatchlistTabs();
        expect(tapped, 'Should have tapped at least 1 watchlist tab').to.be.above(0);
    });

    it('TC 3: Add indices - switch to BSE - back to Watchlist', async function () {
        this.timeout(90000);
        await watchlistPage.goToWatchlist();
        const opened = await watchlistPage.tapAddIndices();
        await assertOrDump(opened, 'TC 3: All Indices screen did not open', 'Tapping "Add Indices" should open the All Indices screen');
        console.log(`  ℹ  Indices listed: ${(await watchlistPage.getAllIndicesNames()).join(', ')}`);

        await assertOrDump(await watchlistPage.tapIndexExchange('BSE'), 'TC 3: BSE toggle not found', 'BSE toggle should be tappable on the All Indices screen');
        await browser.pause(1500);
        const bse = await watchlistPage.pollUntil(() => watchlistPage.isBseFilterSelected(), 6000, 500);
        console.log(`  ℹ  BSE indices listed: ${bse} (${(await watchlistPage.getAllIndicesNames()).join(', ')})`);
        await assertOrDump(bse, 'TC 3: BSE indices not listed after switching', 'Switching to BSE should list the BSE indices');

        await watchlistPage.goToWatchlist();
        await assertOrDump(await watchlistPage.isLoaded(8000), 'TC 3: did not return to Watchlist', 'Should return to Watchlist from All Indices');
    });

    it('TC 4: Bottom navigation - Markets, Orders, Portfolio, Mutual Funds - each back to Watchlist', async function () {
        this.timeout(120000);
        await watchlistPage.goToWatchlist();
        await verifyNavSwitch('Markets', () => watchlistPage.tapNavMarket());
        await verifyNavSwitch('Orders', () => watchlistPage.tapNavOrders());
        await verifyNavSwitch('Portfolio', () => watchlistPage.tapNavPortfolio());
        await verifyNavSwitch('Mutual Funds', () => watchlistPage.tapNavMutualFunds());
    });

    it('TC 5: Hamburger - Funds - Withdraw - back to Funds - Add Funds - back to Watchlist', async function () {
        this.timeout(90000);
        await watchlistPage.goToWatchlist();
        await assertOrDump(await fundsPage.openFunds(), 'TC 5: could not open Funds', 'Should be able to open Funds from the hamburger menu');
        await browser.pause(800);
        await assertOrDump(await fundsPage.isLoaded(8000), 'TC 5: Funds did not load', 'Funds screen should load');

        // Withdraw Funds - opened and left; Proceed is never tapped.
        await assertOrDump(await fundsPage.tapWithdrawFunds(), 'TC 5: could not tap Withdraw Funds', 'Withdraw Funds should be tappable');
        await browser.pause(1000);
        await assertOrDump(await fundsPage.isWithdrawScreenLoaded(), 'TC 5: Withdraw screen did not load', 'Withdraw Funds screen should load');
        await safeBack();
        await browser.pause(800);
        await assertOrDump(await fundsPage.isLoaded(5000), 'TC 5: not back on Funds after Withdraw', 'Should return to Funds from Withdraw Funds');

        // Add Funds - opened and left; no payment method is selected.
        await assertOrDump(await fundsPage.tapAddFunds(), 'TC 5: could not tap Add Funds', 'Add Funds should be tappable');
        await browser.pause(1000);
        await assertOrDump(await fundsPage.isAddFundsScreenLoaded(), 'TC 5: Add Funds screen did not load', 'Add Funds screen should load');
        await safeBack();
        await browser.pause(800);

        await watchlistPage.goToWatchlist();
        await assertOrDump(await watchlistPage.isLoaded(8000), 'TC 5: did not return to Watchlist', 'Should return to Watchlist');
    });

    it('TC 6: Hamburger - NxtOption - Strategy Builder / Buy Call, IV / IVR-IVP scan, OI / OI Change / PCR chart', async function () {
        this.timeout(300000);

        // Strategy Builder (wait 5s) -> Buy Call (wait 5s) -> back
        try {
            await openNxtOptionScreen('Strategy Builder');
            await browser.pause(5000);
            const buyCall = await nxtOptionPage.tapLabel('Buy Call');
            await assertOrDump(buyCall, 'TC 6: Buy Call not found', 'Buy Call should be tappable on Strategy Builder');
            await browser.pause(5000);
            await assertNxtOptionHealthy('Buy Call', ['Buy Call', 'Predefined']);
        } finally {
            await backToWatchlistFromNxtOption('Strategy Builder');
        }

        // IV (wait 5s) -> IVR-IVP scan (wait 5s) -> back
        try {
            await openNxtOptionScreen('IV Analysis');
            await browser.pause(5000);
            const scan = await nxtOptionPage.tapLabel('IVR');
            await assertOrDump(scan, 'TC 6: IVR-IVP Scan not found', 'IVR-IVP Scan should be tappable on IV Analysis');
            await browser.pause(5000);
            await assertNxtOptionHealthy('IVR-IVP Scan', ['IV Charts', 'IVR']);
        } finally {
            await backToWatchlistFromNxtOption('IV Analysis');
        }

        // OI (wait 5s) -> OI Change (wait 2s) -> PCR Chart (wait 5s) -> back
        try {
            await openNxtOptionScreen('OI Analysis');
            await browser.pause(5000);
            const tabLabels = ['OI', 'OI Change', 'PCR Chart'];
            const waits = { 'OI Change': 2000, 'PCR Chart': 5000 };
            for (const tab of ['OI Change', 'PCR Chart']) {
                const tapped = await nxtOptionPage.tapLabel(tab);
                await assertOrDump(tapped, `TC 6: ${tab} not found`, `${tab} should be tappable on OI Analysis`);
                await browser.pause(waits[tab]);
                await assertNxtOptionHealthy(tab, tabLabels);
            }
        } finally {
            await backToWatchlistFromNxtOption('OI Analysis');
        }
    });

    it('TC 7: Hamburger - Basket Orders - back to Watchlist', async function () {
        this.timeout(60000);
        await watchlistPage.goToWatchlist();
        await assertOrDump(await basketPage.openBasketOrdersFromMenu(), 'TC 7: could not open Basket Orders', 'Basket Orders should be tappable in the hamburger menu');
        await browser.pause(1200);
        await assertOrDump(await basketPage.isNewBasketVisible(), 'TC 7: Basket screen did not load', 'Basket screen ("New Basket") should load');
        await watchlistPage.goToWatchlist();
        await assertOrDump(await watchlistPage.isLoaded(8000), 'TC 7: did not return to Watchlist', 'Should return to Watchlist');
    });

    it('TC 8: Hamburger - Alerts - back to Watchlist', async function () {
        this.timeout(60000);
        await watchlistPage.goToWatchlist();
        await assertOrDump(await alertsPage.openAlerts(), 'TC 8: could not open Alerts', 'Alerts should be tappable in the hamburger menu');
        await browser.pause(800);
        await assertOrDump(await alertsPage.isLoaded(8000), 'TC 8: Alerts did not load', 'Alerts screen should load');
        await watchlistPage.goToWatchlist();
        await assertOrDump(await watchlistPage.isLoaded(8000), 'TC 8: did not return to Watchlist', 'Should return to Watchlist');
    });

    it('TC 9: Hamburger - News - back to Watchlist', async function () {
        this.timeout(60000);
        await watchlistPage.goToWatchlist();
        await assertOrDump(await newsPage.openNews(), 'TC 9: could not open News', 'News should be tappable in the hamburger menu');
        await browser.pause(800);
        await assertOrDump(await newsPage.isLoaded(8000), 'TC 9: News did not load', 'News screen should load');
        await watchlistPage.goToWatchlist();
        await assertOrDump(await watchlistPage.isLoaded(8000), 'TC 9: did not return to Watchlist', 'Should return to Watchlist');
    });

    it('TC 10: Logout of the app - verify the toast message', async function () {
        this.timeout(60000);
        await watchlistPage.goToWatchlist();
        const menuOpened = await loginPage.openHamburgerMenu();
        await browser.pause(500);
        const logoutClicked = menuOpened && await loginPage.clickLogout();
        await browser.pause(500);
        const confirmed = logoutClicked && await loginPage.confirmLogout();
        await assertOrDump(!!confirmed, 'TC 10: could not complete the logout flow', 'Hamburger menu → Logout → confirm should all be tappable');

        // The toast is gone within a second or so - checked immediately, before any other wait.
        const toast = await loginPage.waitForToast('Logged out successfully', { timeout: 4000, interval: 100 });
        console.log(`  ℹ  "Logged out successfully" toast shown: ${toast}`);
        await assertOrDump(toast, 'TC 10: logout toast not shown', 'A "Logged out successfully" toast should be shown after logout');

        await assertOrDump(await loginPage.waitForLoginScreen(15000), 'TC 10: Login screen not shown after logout', 'Login screen should reappear after logging out');
    });
});

// ════════════════════════════════════════════════════════════════════════════════
// Index streaming check — 09:00
// ════════════════════════════════════════════════════════════════════════════════
describe('Index Streaming Check', () => {
    afterEach(function () { logOutcome(this); });

    before(async function () {
        this.timeout(120000);
        skipUnlessScheduled(this, 'SANITY_INDEX_STREAM_TIME', '09:00');
        await clearAppData();
    });

    it('TC 1: Login to the app', async function () {
        this.timeout(420000);
        await loginToApp();
    });

    it('TC 2: App lands on the Watchlist screen', async function () {
        this.timeout(30000);
        await assertOrDump(await watchlistPage.isLoaded(20000), 'TC 2: Watchlist not shown', 'App should land on the Watchlist screen after login');
    });

    it('TC 3: Navigate to Markets from the bottom navigation', async function () {
        this.timeout(30000);
        await watchlistPage.goToWatchlist();
        await watchlistPage.tapNavMarket();
        await assertOrDump(await marketsPage.isLoaded(10000), 'TC 3: Markets not shown', 'Markets screen should open from the bottom navigation');
    });

    it('TC 4: Nifty 50 Index - quote values stream for 10s, chart, back to Markets', async function () {
        this.timeout(150000);
        await checkSearchedSymbolStreaming('TC 4', 'Nifty 50', 1, { seconds: 10 });
        await ensureOnMarkets();
    });

    it('TC 5: Sensex Index - quote values stream for 10s, chart, back to Markets', async function () {
        this.timeout(150000);
        await checkSearchedSymbolStreaming('TC 5', 'Sensex', 1, { seconds: 10 });
        await ensureOnMarkets();
    });

    it('TC 6: Crudeoil (MCX) - quote values and market depth stream for 20s, chart, back to Markets', async function () {
        this.timeout(150000);
        // Lenient: any one of LTP / change / change % / depth changing passes, and is named in the log.
        await checkSearchedSymbolStreaming('TC 6', 'crudeoil', 1, { seconds: 20, lenient: true, depth: true });
        await ensureOnMarkets();
    });

    it('TC 7: Currency (CDS) - first listed mover streams for 10s, chart, back to Markets', async function () {
        this.timeout(150000);
        await assertOrDump(await ensureOnMarkets(), 'TC 7: not on Markets', 'Should be on the Markets screen');
        await assertOrDump(await marketsPage.tapTab('Currency'), 'TC 7: Currency tab not tappable', 'Currency tab should be tappable');
        await browser.pause(1500);

        // Top Gainers shows by default; fall through Top Losers -> OI Gainers -> OI Losers until a
        // list has symbols.
        let rows = await getMoversRows();
        let listed = rows.length ? 'Top Gainers (default)' : null;
        for (const sub of ['Top Losers', 'OI Gainers', 'OI Losers']) {
            if (rows.length) break;
            console.log(`  ℹ  No symbols listed - trying "${sub}"`);
            if (await watchlistPage.findAndTap(`//*[contains(@content-desc,"${sub}")]`, 4000)) {
                await browser.pause(1500);
                rows = await getMoversRows();
                if (rows.length) listed = sub;
            }
        }
        await assertOrDump(rows.length > 0, 'TC 7: no Currency symbols in any movers list', 'Some Currency movers list (Top Gainers / Top Losers / OI Gainers / OI Losers) should list symbols');
        console.log(`  ℹ  Symbols listed under ${listed}. First: ${(await rows[0].getAttribute('content-desc')).split(/\n|&#10;/)[0]}`);
        await rows[0].click();
        await browser.pause(1200);

        await assertOrDump(await quotePage.isLoaded(8000), 'TC 7: Quote did not open', 'Quote screen should open after tapping the first symbol');
        const symbol = (await quotePage.getHeaderCard() || {}).name || 'Currency mover';
        const { expanded } = await quotePage.expandBottomQuotePanel();
        await assertOrDump(expanded, 'TC 7: Quote did not expand', 'Swiping up on the Quote screen should expand it');
        // Lenient: any one value changing passes.
        await verifyStreaming('TC 7', symbol, { seconds: 10, lenient: true });
        await verifyChart('TC 7', symbol);
        await ensureOnMarkets();
    });
});

// ════════════════════════════════════════════════════════════════════════════════
// Symbols streaming check — 09:15
// ════════════════════════════════════════════════════════════════════════════════
describe('Symbols Streaming Check', () => {
    afterEach(function () { logOutcome(this); });

    before(async function () {
        this.timeout(120000);
        skipUnlessScheduled(this, 'SANITY_SYMBOLS_STREAM_TIME', '09:15');
        await clearAppData();
    });

    it('TC 1: Login to the app', async function () {
        this.timeout(420000);
        await loginToApp();
    });

    it('TC 2: App lands on the Watchlist screen', async function () {
        this.timeout(30000);
        await assertOrDump(await watchlistPage.isLoaded(20000), 'TC 2: Watchlist not shown', 'App should land on the Watchlist screen after login');
    });

    it('TC 3: Navigate to Markets from the bottom navigation', async function () {
        this.timeout(30000);
        await watchlistPage.goToWatchlist();
        await watchlistPage.tapNavMarket();
        await assertOrDump(await marketsPage.isLoaded(10000), 'TC 3: Markets not shown', 'Markets screen should open from the bottom navigation');
    });

    it('TC 4: Reliance (1st listed symbol) - quote values stream for 20s, chart, back to Markets', async function () {
        this.timeout(150000);
        await checkSearchedSymbolStreaming('TC 4', 'Reliance', 1, { seconds: 20 });
        await ensureOnMarkets();
    });

    it('TC 5: Reliance (2nd listed symbol) - quote values stream for 20s, chart, back to Markets', async function () {
        this.timeout(150000);
        await checkSearchedSymbolStreaming('TC 5', 'Reliance', 2, { seconds: 20 });
        await ensureOnMarkets();
    });
});
