const DriverManager = require('../driver/DriverManager');
const SplashPage = require('../pages/SplashPage');
const { MarketsPage } = require('../pages/MarketsPage');
const PriceAlertPage = require('../pages/PriceAlertPage');
const permissionHandler = require('../utils/permissionHandler');
const { createLogger, getFailedTCs } = require('../utils/logger');

const { logFile, entries } = createLogger('Alerts');
console.log(`Logging this run to: ${logFile}`);

// TC 1  Launch the app
// TC 2  NSE market timing (Equity) - outside it the remaining TCs are skipped
// TC 3  Markets from the bottom navigation
// TC 4  Market screen on Equity (selected if not)
// TC 5  First index in the Equity index bar -> its Quote
// TC 6  Add Alert -> Set Alert for the same symbol, with LTP / change / change %
// Condition = ALERT_CONDITION (default Greater than or Equal to). For a Lesser condition the
// directions flip: TC 7 uses LTP + 0.05%, TC 8 uses LTP - 0.05%, TC 14 enters -0.01%.
// TC 7  "Is" selector: 4 options -> the condition; Value = LTP - 0.05% -> Create Alert ->
//       notification prompt (Cancel / Turn On) -> Cancel -> Create Alert -> Turn On -> Globe
//       Capital notification page in Settings -> toggle on -> back -> "The rule condition is
//       already met" toast, still on Set Alert
// TC 8  Value = LTP + 0.05% -> Create Alert -> "Alert created" toast naming the symbol
// TC 9  Back on Markets (Equity)
// TC 10 Hamburger -> Alerts: the alert is Enabled (Disabled if already triggered), created today
//       not more than 15 min ago, condition Last Traded Price Greater than or Equal to <value>
// TC 11 Tap the alert -> details with Disable (Enable if disabled), Edit and Delete
// TC 12 Disable -> "Alert disabled" toast, row Disabled
// TC 13 Tap the alert -> Enable -> "Alert enabled" toast, row Enabled
// TC 14 Tap the alert -> Edit -> Or Percentage 0.01 (-0.01 for Lesser) -> Modify Alert -> "Alert Updated" toast
// TC 15 Wait for the alert to trigger -> Globe Capital notification (header Price Alert) with the
//       symbol + condition
// TC 16 Triggered alert switched to Disabled on the Alerts screen
// TC 17 Tap the alert -> Enable -> "Alert enabled" toast (condition not met: row Enabled) or "The
//       rule condition is already met" toast (row stays Disabled)
// TC 18 Tap the alert -> DELETE -> confirm Delete -> toast, row removed

// Trading hours, same as tests/Orders/OrderBook.test.js's MARKET_HOURS / marketClosedMessage
// (ported, not imported - requiring that file would run its whole test). IST, Mon-Fri, [open,
// close) in minutes after midnight: exactly the close time is outside. Exchange holidays are not
// known here, so a weekday holiday still runs.
const MARKET_HOURS = {
    NSE: { open: 9 * 60 + 15, close: 15 * 60 + 30 },
};

function nowInIST() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(p => [p.type, p.value]));
    return { weekday: parts.weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute), label: `${parts.weekday} ${parts.hour}:${parts.minute} IST` };
}

const fmtMinutes = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// null while `exchange` is open, else the "Market closed" message.
function marketClosedMessage(exchange) {
    const { open, close } = MARKET_HOURS[exchange];
    const now = nowInIST();
    const weekend = now.weekday === 'Sat' || now.weekday === 'Sun';
    if (!weekend && now.minutes >= open && now.minutes < close) return null;
    return `Market closed (${exchange} trades ${fmtMinutes(open)}-${fmtMinutes(close)} IST, Mon-Fri; now ${now.label})`;
}

const tc = (no, text) => console.log(`\nTC ${no}: ${text}`);
const verdict = ok => (ok ? 'PASS' : 'FAIL');

// How long to wait for a price alert to trigger (minutes) - ALERT_WAIT_MIN overrides it.
const ALERT_WAIT_MS = Number(process.env.ALERT_WAIT_MIN || 10) * 60 * 1000;

// 0.05% above the LTP, rounded UP to the 0.05 tick so it stays strictly above the LTP.
function alertValueAbove(ltp) {
    const raw = Math.round(ltp * 1.0005 * 1e6) / 1e6;
    let v = Math.ceil(raw * 20 - 1e-9) / 20;
    if (v <= ltp) v += 0.05;
    return v.toFixed(2);
}

// 0.05% below the LTP, rounded DOWN to the 0.05 tick so it stays strictly below the LTP.
function alertValueBelow(ltp) {
    const raw = Math.round(ltp * 0.9995 * 1e6) / 1e6;
    let v = Math.floor(raw * 20 + 1e-9) / 20;
    if (v >= ltp) v -= 0.05;
    return v.toFixed(2);
}

const APP_PACKAGE = 'com.iouring.globecapital';
const CONDITION_OPTIONS = ['Greater than', 'Greater than or Equal to', 'Less than', 'Less than or Equal to'];
// "Lesser than" and "Less than" are treated as the same option.
const normCondition = s => String(s || '').toLowerCase().replace(/\blesser\b/, 'less').replace(/\s+/g, ' ').trim();
// The "Is" condition the alert is created with - ALERT_CONDITION overrides it (one of CONDITION_OPTIONS).
const ALERT_CONDITION = process.env.ALERT_CONDITION || 'Lesser Than';
const CONDITION_OPERATOR = { 'greater than': '>', 'greater than or equal to': '>=', 'less than': '<', 'less than or equal to': '<=' }[normCondition(ALERT_CONDITION)];
if (!CONDITION_OPERATOR) throw new Error(`ALERT_CONDITION "${ALERT_CONDITION}" is not one of: ${CONDITION_OPTIONS.join(', ')}`);
// A Lesser condition triggers on a fall: the alert value goes below the LTP and the edited
// percentage is negative; the "already met" value (TC 7) goes above the LTP instead.
const LESSER = CONDITION_OPERATOR.startsWith('<');
const EDIT_PERCENTAGE = LESSER ? '-0.01' : '0.01';
const CONDITION_MET = /rule condition is already met/i;
const ALERT_CREATED = /alert created/i;

// An Alerts row's "Created/Triggered at YYYY-MM-DD HH:MM[:SS]" (device time, IST): is it today, and
// at most 15 min ago? { today, recent, ageMin }.
function checkAlertTime(at) {
    const [date, time] = String(at || '').split(/[ T]/);
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const ts = Date.parse(`${date}T${time && time.length === 5 ? `${time}:00` : time}+05:30`);
    if (!Number.isFinite(ts)) return { today: false, recent: false, ageMin: null };
    const ageMin = (Date.now() - ts) / 60000;
    return { today: date === todayIST, recent: ageMin >= -1 && ageMin <= 15, ageMin };
}

const fieldMatches = (shown, expected) => shown != null && Math.abs(parseFloat(String(shown).replace(/,/g, '')) - Number(expected)) < 0.001;

// The app resumes where the previous run left it (noReset) - e.g. on search or a Quote, with no
// bottom navigation - so back out until the Market nav button is visible.
async function backToBottomNav(driver, marketsPage, maxBackPresses = 4) {
    for (let i = 0; i <= maxBackPresses; i++) {
        if (await marketsPage.isElementVisible(marketsPage.marketNavButton, 1500)) return true;
        if (await marketsPage.isElementVisible(marketsPage.searchScreen, 500)) {
            await marketsPage.closeGlobalSearch();
            continue;
        }
        if (i < maxBackPresses) {
            await driver.back();
            await marketsPage.pause(800);
        }
    }
    return false;
}

// Opens the Market screen from the bottom navigation and waits for its segment tabs.
async function openMarketScreen(driver, marketsPage) {
    if (!(await backToBottomNav(driver, marketsPage))) throw new Error('Could not get back to the bottom navigation');
    await marketsPage.clickMarketNavButton();
    return marketsPage.isElementVisible(marketsPage.equityTab, 10000);
}

async function run() {
    const driver = await DriverManager.getDriver();
    try {
        const splashPage = new SplashPage(driver);
        const marketsPage = new MarketsPage(driver);
        const alertPage = new PriceAlertPage(driver);
        const sym = PriceAlertPage.normSymbol;

        tc(1, 'Launching the app...');
        await splashPage.launch();
        await splashPage.pause(3000);
        await permissionHandler.dismissAllPermissions(driver);

        tc(2, 'Verifying the Equity (NSE) market timing...');
        const closed = marketClosedMessage('NSE');
        console.log(`Equity (NSE): ${closed || 'Market open'}`);
        // IGNORE_MARKET_HOURS=1 runs the remaining steps anyway (debugging after hours - the LTP
        // doesn't move then, so the alert never triggers).
        if (closed && process.env.IGNORE_MARKET_HOURS === '1') {
            console.log('IGNORE_MARKET_HOURS=1 - continuing although the market is closed');
        } else if (closed) {
            console.log('Equity market closed - remaining steps skipped');
            return;
        }

        tc(3, 'Clicking Markets in the bottom navigation and verifying the Market screen...');
        const marketLoaded = await openMarketScreen(driver, marketsPage);
        console.log(`Market screen displayed: ${verdict(marketLoaded)}`);
        if (!marketLoaded) throw new Error('Market screen did not load');

        tc(4, 'Verifying the Market screen is on Equity (selecting Equity if not)...');
        if (await marketsPage.isSegmentTabSelected(marketsPage.equityTab)) {
            console.log('Market screen launched on Equity: PASS');
        } else {
            console.log('Market screen did not launch on Equity - selecting Equity');
            if (!(await marketsPage.clickSegmentTab('Equity', marketsPage.equityTab))) throw new Error('Could not select the Equity tab');
        }

        tc(5, 'Equity: clicking the first index in the index bar...');
        const quote = await marketsPage.openFirstIndexBarQuote();
        if (!quote) throw new Error('First index in the Equity index bar did not open its Quote');

        tc(6, `Clicking Add Alerts and verifying the Alerts screen for ${quote.symbol}...`);
        if (!(await alertPage.tapAddAlertOnQuote())) throw new Error(`FAIL: Add Alert not found on the ${quote.symbol} Quote`);
        const screen = await alertPage.readSetAlertScreen();
        await alertPage.dumpPageSource(`alerts_set_alert_${sym(quote.symbol)}`);
        console.log(`Set Alert screen opened: ${verdict(screen.open && screen.ltp != null)}`);
        if (!screen.open || screen.ltp == null) throw new Error('FAIL: Set Alert screen (with its LTP line) did not open');
        const sameSymbol = [screen.symbol, screen.ltpSymbol].some(x => sym(x) && (sym(x).includes(sym(quote.symbol)) || sym(quote.symbol).includes(sym(x))));
        console.log(`Symbol name: ${screen.symbol}${screen.company ? ` (${screen.company})` : ''} - matches the Quote's ${quote.symbol}: ${verdict(sameSymbol)}`);
        console.log(`LTP: ${screen.ltpText} - displayed: ${verdict(Number.isFinite(screen.ltp) && screen.ltp > 0)}`);
        console.log(`Change: ${screen.change} - displayed: ${verdict(Number.isFinite(screen.change))}`);
        console.log(`Change %: ${screen.changePct}% - displayed: ${verdict(Number.isFinite(screen.changePct))}`);
        if (screen.condition) console.log(`Condition: Last Traded Price ${screen.condition}`);

        tc(7, `Verifying the "Is" condition options, then a value already met (0.05% ${LESSER ? 'above' : 'below'} LTP) with the notification prompt...`);
        // "Is" selector -> 4 options -> ALERT_CONDITION (Greater than or Equal to by default).
        if (!(await alertPage.openConditionSelector())) throw new Error('FAIL: "Is" condition selector not found on Set Alert');
        const options = await alertPage.readConditionOptions();
        await alertPage.dumpPageSource('alerts_condition_options');
        const shownOptions = options.map(o => normCondition(o.name));
        console.log(`Condition options displayed: ${options.map(o => o.name).join(', ') || 'none'}`);
        const missing = CONDITION_OPTIONS.filter(o => !shownOptions.includes(normCondition(o)));
        console.log(`4 options (${CONDITION_OPTIONS.join(' / ')}) displayed: ${verdict(options.length === 4 && !missing.length)}${missing.length ? ` - missing: ${missing.join(', ')}` : ''}`);
        const selected = await alertPage.selectCondition(ALERT_CONDITION);
        console.log(`"${ALERT_CONDITION}" selected (current selection: ${selected || 'not read'}): ${verdict(normCondition(selected) === normCondition(ALERT_CONDITION))}`);
        if (!selected) throw new Error(`FAIL: could not select "${ALERT_CONDITION}"`);

        // Value 0.05% below the LTP for Greater (above it for Lesser): the condition is already true,
        // so the app refuses it. The LTP is re-read right before typing so a live tick doesn't move
        // it past the entry.
        const live = await alertPage.readSetAlertScreen(3000);
        const ltpNow = live.ltp != null ? live.ltp : screen.ltp;
        const metValue = LESSER ? alertValueAbove(ltpNow) : alertValueBelow(ltpNow);
        console.log(`Entering ${metValue} (0.05% ${LESSER ? 'above' : 'below'} LTP ${ltpNow.toFixed(2)}) in Value`);
        const atBelow = await alertPage.enterAlertValue(metValue);
        console.log(`Value field shows ${atBelow.value} (expected ${metValue}): ${verdict(fieldMatches(atBelow.value, metValue))}`);
        if (atBelow.percentage != null) console.log(`Or Percentage field: ${atBelow.percentage}%`);

        // Create Alert while notifications are off -> prompt with Cancel / Turn On.
        const watchRegex = /rule condition is already met|alert created/i;
        const failIfCreated = toast => {
            if (ALERT_CREATED.test(toast || '')) {
                // The LTP ticked past the entered value before the tap - an alert was really created.
                console.log(`An alert was created at ${metValue} instead of "The rule condition is already met" ("${toast}"): FAIL`);
                throw new Error(`FAIL: alert created at ${metValue} - stopping`);
            }
        };
        const first = await alertPage.tapCreateAlertAndWatch(watchRegex);
        if (!first.tapped) throw new Error('FAIL: Create Alert button not found');
        failIfCreated(first.toast);
        let conditionToast = first.toast;
        if (!first.prompt) {
            // No popup (notifications already on) - the Cancel / Turn On / Settings scenario is
            // skipped and the toast from this tap is verified below.
            const granted = alertPage.isNotificationPermissionGranted();
            console.log(`Notification permission popup not displayed (Globe Capital notifications ${granted === true ? 'already on' : granted === false ? 'off' : 'state unknown'}) - permission popup scenario skipped`);
            if (!conditionToast) conditionToast = await alertPage.captureToast(watchRegex, 2000);
            failIfCreated(conditionToast);
        } else {
            console.log(`Notification permission popup displayed on Create Alert: PASS${first.prompt.message ? ` ("${first.prompt.message}")` : ''}`);
            await alertPage.dumpPageSource('alerts_notification_prompt');
            console.log(`Cancel button displayed: ${verdict(!!first.prompt.cancel)}`);
            console.log(`Turn On button displayed: ${verdict(!!first.prompt.turnOn)}`);

            // Cancel -> prompt closes, still on Set Alert.
            await alertPage.tapNode(first.prompt.cancel);
            await alertPage.pause(1200);
            const closed = !(await alertPage.isPromptShown());
            console.log(`Cancel closed the popup: ${verdict(closed)}`);
            console.log(`Still on Set Alert after Cancel: ${verdict(await alertPage.isSetAlertScreenOpen())}`);

            // Create Alert again -> prompt again -> Turn On -> app's notification page in Settings.
            console.log('Clicking Create Alert again...');
            const second = await alertPage.tapCreateAlertAndWatch(watchRegex);
            failIfCreated(second.toast);
            console.log(`Notification permission popup displayed again: ${verdict(!!second.prompt)}`);
            if (!second.prompt) {
                conditionToast = second.toast;
            } else {
                await alertPage.tapNode(second.prompt.turnOn);
                console.log('Clicked Turn On');
                const inSettings = await alertPage.waitForPackage('com.android.settings');
                await alertPage.dumpPageSource('alerts_settings_notifications');
                const settingsLabels = (await alertPage.getTextElements()).map(n => n.text);
                const appPage = settingsLabels.some(t => /globe\s*capital/i.test(t));
                console.log(`Navigated to device Settings: ${verdict(inSettings)}`);
                console.log(`Settings page is Globe Capital's notification page: ${verdict(appPage)}`);
                const toggle = await alertPage.enableNotificationToggle();
                if (!toggle.found) console.log('Notification toggle not found on the Settings page: FAIL');
                else console.log(`Notification toggle ${toggle.before ? 'already on' : 'turned on'} (now ${toggle.after ? 'ON' : 'OFF'}): ${verdict(toggle.after)}`);

                const backInApp = await alertPage.returnToApp(APP_PACKAGE);
                console.log(`Navigated back to the app: ${verdict(backInApp)}`);
                console.log(`Back on Set Alert: ${verdict(await alertPage.isSetAlertScreenOpen(5000))}`);

                // The condition-met toast after returning - Create Alert is tapped again if the app
                // doesn't show it on its own.
                conditionToast = await alertPage.captureToast(watchRegex, 3000);
                if (!conditionToast) {
                    console.log('Clicking Create Alert again after turning notifications on...');
                    const third = await alertPage.tapCreateAlertAndWatch(watchRegex);
                    if (third.prompt) console.log('Notification permission popup still displayed after turning notifications on: FAIL');
                    conditionToast = third.toast;
                }
                failIfCreated(conditionToast);
            }
        }
        console.log(`"The rule condition is already met" toast shown${conditionToast ? ` ("${conditionToast}")` : ''}: ${verdict(CONDITION_MET.test(conditionToast || ''))}`);
        const stillOnSetAlert = await alertPage.isSetAlertScreenOpen();
        console.log(`Still on Set Alert (no alert created at ${metValue}): ${verdict(stillOnSetAlert)}`);
        if (!stillOnSetAlert) throw new Error(`FAIL: left Set Alert after Create Alert at ${metValue}`);

        // The LTP is re-read: the Settings detour above takes a while.
        const live2 = await alertPage.readSetAlertScreen(3000);
        const ltpValue = (live2.ltp != null ? live2.ltp : ltpNow).toFixed(2);
        // Greater: 0.05% above the LTP; Lesser: 0.05% below it - not met yet, so the alert is created.
        const value = LESSER ? alertValueBelow(Number(ltpValue)) : alertValueAbove(Number(ltpValue));
        tc(8, `Entering ${value} (0.05% ${LESSER ? 'below' : 'above'} LTP ${ltpValue}) in Value and creating the alert...`);
        const entered = await alertPage.enterAlertValue(value);
        const valueOk = fieldMatches(entered.value, value);
        console.log(`Value field shows ${entered.value} (expected ${value}): ${verdict(valueOk)}`);
        if (entered.percentage != null) console.log(`Or Percentage field: ${entered.percentage}%`);
        if (!valueOk) throw new Error('FAIL: Value field did not take the alert value');
        const alertCreatedAt = Date.now();
        const created = await alertPage.tapCreateAlert(/alert(?: has been| was| successfully)? (?:created|set|added)|created successfully|rule condition is already met/i, 6000);
        if (!created.tapped) throw new Error('FAIL: Create Alert button not found');
        const createdToast = !!created.message && !CONDITION_MET.test(created.message);
        console.log(`"Alert created" toast shown${created.message ? ` ("${created.message}")` : ''}: ${verdict(createdToast)}`);
        if (!created.message) console.log(`  New text seen after Create Alert: ${created.newLabels && created.newLabels.length ? created.newLabels.map(l => `"${l}"`).join(', ') : 'none'}`);
        if (createdToast) {
            const named = [screen.symbol, screen.ltpSymbol, quote.symbol].some(x => sym(x) && sym(created.message).includes(sym(x)));
            console.log(`Toast names the symbol ${screen.symbol || quote.symbol}: ${verdict(named)}`);
            const pos = await alertPage.lastToastPosition();
            if (pos) console.log(`Toast displayed at the bottom of the screen: ${verdict(pos === 'bottom')}`);
            else console.log('Toast position not reported by the UI tree (system toast) - not checked');
        } else if (/rule condition is already met/i.test(created.message || '')) {
            throw new Error(`FAIL: ${value} was already met (LTP moved ${LESSER ? 'below' : 'above'} it) - no alert created`);
        }

        tc(9, 'Verifying the return to Markets...');
        if (await marketsPage.isSegmentTabSelected(marketsPage.equityTab)) console.log('Back on Markets (Equity) after creating the alert: PASS');
        else await marketsPage.navigateBackToSegmentTab('Equity', marketsPage.equityTab, 'Set Alert', 4);

        // The alert's symbol as the Alerts list names it ("Alert condition for <symbol>: ...").
        const rowSymbol = screen.ltpSymbol || quote.symbol;
        // Every value this alert has had - the notification may arrive for either (edited in TC 14).
        const alertValues = [Number(value)];
        let currentValue = Number(value);

        tc(10, 'Opening Alerts from the hamburger menu and verifying the created alert...');
        const alertsOpen = await alertPage.openAlertsFromHamburger();
        console.log(`Alerts screen opened from the hamburger menu: ${verdict(alertsOpen)}`);
        if (!alertsOpen) throw new Error('FAIL: Alerts screen did not open from the hamburger menu');
        const row = await alertPage.findAlertRow(rowSymbol, [currentValue]);
        await alertPage.dumpPageSource('alerts_list');
        console.log(`Alert for ${rowSymbol} at ${value} listed: ${verdict(!!row)}`);
        if (!row) throw new Error(`FAIL: alert for ${rowSymbol} at ${value} not found on the Alerts screen`);
        console.log(`  ${row.desc.split(', Double tap')[0]}`);
        const triggered = /^Triggered$/i.test(row.when);
        const expectedStatus = triggered ? 'Disabled' : 'Enabled';
        console.log(`Status ${row.status} (${triggered ? 'already triggered' : 'not triggered yet'} - expected ${expectedStatus}): ${verdict(row.status.toLowerCase() === expectedStatus.toLowerCase())}`);
        const time = checkAlertTime(row.at);
        console.log(`${row.when} at ${row.at} - today: ${verdict(time.today)}, ${time.ageMin == null ? 'age unknown' : `${time.ageMin.toFixed(1)} min ago`} (not more than 15 min): ${verdict(time.recent)}`);
        const conditionOk = /last traded price/i.test(row.field) && normCondition(row.condition) === normCondition(ALERT_CONDITION) && Math.abs(row.value - currentValue) < 0.001;
        console.log(`Condition "${row.field} ${row.condition} ${row.value}" (expected Last Traded Price ${ALERT_CONDITION} ${value}): ${verdict(conditionOk)}`);

        tc(11, 'Clicking the alert and verifying the alert details with Disable/Enable, Edit and Delete...');
        let details = await alertPage.openAlertDetails(row);
        await alertPage.dumpPageSource('alerts_details');
        console.log(`Alert details displayed: ${verdict(details.open)}`);
        // The first button is Disable for an enabled alert, Enable for a disabled (triggered) one.
        const firstAction = row.status.toLowerCase() === 'enabled' ? 'Disable' : 'Enable';
        const secondAction = firstAction === 'Disable' ? 'Enable' : 'Disable';
        console.log(`${firstAction} button displayed${details.toggle ? ` ("${details.toggle.label.split(',')[0]}")` : ''}: ${verdict(!!details.toggle && new RegExp(`^${firstAction}`, 'i').test(details.toggle.label))}`);
        console.log(`Edit button displayed: ${verdict(!!details.edit)}`);
        console.log(`Delete button displayed: ${verdict(!!details.delete)}`);
        if (!details.toggle) throw new Error(`FAIL: ${firstAction} button not found on the alert details`);

        // Taps the details' Disable/Enable button, checks its toast and the row's new status.
        const toggleAlert = async (d, action) => {
            await alertPage.tapNode(d.toggle);
            const toast = await alertPage.captureToast(new RegExp(`alert ${action}d`, 'i'));
            console.log(`"Alert ${action.toLowerCase()}d" toast shown${toast ? ` ("${toast}")` : ''}: ${verdict(!!toast)}`);
            await alertPage.pause(1000);
            if (!(await alertPage.isAlertsScreenOpen(3000))) {
                await driver.back();
                await alertPage.pause(1000);
            }
            const r = await alertPage.findAlertRow(rowSymbol, [currentValue]);
            console.log(`Alert now in ${action.toLowerCase()}d state${r ? ` (Status: ${r.status})` : ''}: ${verdict(!!r && r.status.toLowerCase() === `${action.toLowerCase()}d`)}`);
            return r;
        };

        tc(12, `Clicking ${firstAction} and verifying the "Alert ${firstAction.toLowerCase()}d" toast and state...`);
        let current = await toggleAlert(details, firstAction);
        if (!current) throw new Error(`FAIL: alert for ${rowSymbol} at ${value} not found after ${firstAction}`);

        tc(13, `Clicking the alert, then ${secondAction}, and verifying the "Alert ${secondAction.toLowerCase()}d" toast and state...`);
        details = await alertPage.openAlertDetails(current);
        console.log(`${secondAction} button displayed: ${verdict(!!details.toggle && new RegExp(`^${secondAction}`, 'i').test(details.toggle.label))}`);
        if (!details.toggle) throw new Error(`FAIL: ${secondAction} button not found on the alert details`);
        current = await toggleAlert(details, secondAction);
        if (!current) throw new Error(`FAIL: alert for ${rowSymbol} at ${value} not found after ${secondAction}`);

        tc(14, `Clicking the alert, then Edit, changing the percentage to ${EDIT_PERCENTAGE}% and clicking Modify Alert...`);
        details = await alertPage.openAlertDetails(current);
        if (!details.edit) throw new Error('FAIL: Edit button not found on the alert details');
        await alertPage.tapNode(details.edit);
        const editOpen = await alertPage.isEditAlertScreenOpen();
        await alertPage.dumpPageSource('alerts_edit');
        console.log(`Edit alert screen (with Modify Alert) opened: ${verdict(editOpen)}`);
        if (!editOpen) throw new Error('FAIL: Edit alert screen did not open');
        // Lesser conditions take a negative percentage (-0.01) so the value stays below the LTP.
        const edited = await alertPage.enterAlertPercentage(EDIT_PERCENTAGE);
        console.log(`Or Percentage field shows ${edited.percentage} (expected ${EDIT_PERCENTAGE}): ${verdict(fieldMatches(edited.percentage, EDIT_PERCENTAGE))}`);
        console.log(`Value field now ${edited.value}`);
        // "Modify Alert" alone is the screen title; the button is "Modify Alert, Double tap to update
        // alert" (ui_dumps/alerts_edit.xml) - matching the bare words tapped the title.
        const modified = await alertPage.tapButtonAndCaptureToast(/^Modify Alert, Double tap/i, /alert updated|rule condition is already met/i, 6000);
        if (!modified.tapped) throw new Error('FAIL: Modify Alert button not found');
        const updated = /alert updated/i.test(modified.message || '');
        console.log(`"Alert Updated" toast shown${modified.message ? ` ("${modified.message}")` : ''}: ${verdict(updated)}`);
        if (!modified.message) console.log(`  New text seen after Modify Alert: ${modified.newLabels && modified.newLabels.length ? modified.newLabels.map(l => `"${l}"`).join(', ') : 'none'}`);
        const newValue = parseFloat(String(edited.value || '').replace(/,/g, ''));
        if (updated && Number.isFinite(newValue)) {
            currentValue = newValue;
            alertValues.push(newValue);
            if (!(await alertPage.isAlertsScreenOpen(5000))) {
                await driver.back();
                await alertPage.pause(1000);
            }
            const r = await alertPage.findAlertRow(rowSymbol, [newValue]);
            console.log(`Alert listed with the updated value ${newValue.toFixed(2)}${r ? ` (${r.condition}, Status: ${r.status})` : ''}: ${verdict(!!r)}`);
        }

        tc(15, `Waiting up to ${ALERT_WAIT_MS / 60000} min for the ${quote.symbol} alert (LTP ${CONDITION_OPERATOR} ${currentValue.toFixed(2)}) to trigger...`);
        // Only notifications posted after this alert was created count (older runs leave theirs).
        const { notification, waitedMs } = await alertPage.waitForAlertNotification({ symbol: rowSymbol, values: alertValues, sinceMs: alertCreatedAt - 2 * 60 * 1000, timeoutMs: ALERT_WAIT_MS });
        if (!notification) {
            console.log(`No Globe Capital notification for ${quote.symbol} at ${alertValues.map(v => v.toFixed(2)).join(' / ')} within ${ALERT_WAIT_MS / 60000} min: FAIL`);
        } else {
            console.log(`Notification received after ${Math.round(waitedMs / 1000)}s: PASS`);
            console.log(`  Title: ${notification.title}`);
            console.log(`  Text: ${notification.text}`);
            console.log('Notification posted by Globe Capital (com.iouring.globecapital): PASS');
            console.log(`Notification header "${notification.title}" (expected Price Alert): ${verdict(/^price alert$/i.test((notification.title || '').trim()))}`);
            // "Alert Nifty 50 is triggered with condition LTP >= 25715.54, Currently LTP is 25715.60."
            const cond = (notification.text.match(/condition\s+(.+?)(?:,|$)/i) || [])[1] || null;
            const condValue = cond ? parseFloat((cond.match(/(-?[\d,]+(?:\.\d+)?)\s*$/) || [])[1]?.replace(/,/g, '')) : NaN;
            const condOp = ((cond || '').match(/>=|<=|≥|≤|>|</) || [])[0];
            const opOk = { '≥': '>=', '≤': '<=' }[condOp] === CONDITION_OPERATOR || condOp === CONDITION_OPERATOR;
            const condOk = !!cond && opOk && alertValues.some(v => Math.abs(v - condValue) < 0.001);
            console.log(`Notification names ${quote.symbol}: ${verdict(sym(notification.text).includes(sym(rowSymbol)))}`);
            console.log(`Notification condition "${cond || 'not found'}" (expected LTP ${CONDITION_OPERATOR} ${alertValues.map(v => v.toFixed(2)).join(' or ')}): ${verdict(condOk)}`);
            const shade = await alertPage.verifyNotificationInShade(notification, `alerts_notification_shade_${sym(rowSymbol)}`);
            console.log(`Notification shown in the shade with the "Globe Capital" name${shade.expanded ? ' (after expanding it)' : ''}: ${verdict(shade.appNameShown)}`);
            console.log(`Notification header "Price Alert" shown in the shade: ${verdict(shade.labels.some(l => /^price alert$/i.test(l.trim())))}`);
            console.log(`Notification text shown in the shade: ${verdict(shade.textShown)}`);
        }
        if (!notification) {
            console.log('No alert notification - TC 16-18 (triggered state, Enable, Delete) skipped');
            return;
        }

        tc(16, `Verifying the triggered ${rowSymbol} alert switched to the disabled state...`);
        // The list may still show the pre-trigger state - reopen Alerts from the hamburger to reload it.
        let trig = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (!(await alertPage.isAlertsScreenOpen(3000)) || attempt > 0) {
                if (await alertPage.isAlertsScreenOpen(1000)) {
                    await driver.back();
                    await alertPage.pause(1000);
                }
                if (!(await alertPage.openAlertsFromHamburger())) throw new Error('FAIL: Alerts screen did not open from the hamburger menu');
            }
            trig = await alertPage.findAlertRow(rowSymbol, alertValues, 2);
            if (trig && trig.status.toLowerCase() === 'disabled') break;
            await alertPage.pause(2000);
        }
        if (!trig) throw new Error(`FAIL: triggered alert for ${rowSymbol} not found on the Alerts screen`);
        console.log(`  ${trig.desc}`);
        console.log(`Alert switched to disabled state (Status: ${trig.status}, ${trig.when} at ${trig.at}): ${verdict(trig.status.toLowerCase() === 'disabled')}`);
        currentValue = trig.value;

        tc(17, 'Clicking the alert, then Enable, and verifying the toast...');
        details = await alertPage.openAlertDetails(trig);
        const enableShown = !!details.toggle && /^Enable/i.test(details.toggle.label);
        console.log(`Enable button displayed: ${verdict(enableShown)}`);
        if (!details.toggle) throw new Error('FAIL: Enable button not found on the alert details');
        await alertPage.tapNode(details.toggle);
        const enableToast = await alertPage.captureToast(/alert enabled|condition is already met/i, 6000);
        const conditionAlreadyMet = /condition is already met/i.test(enableToast || '');
        if (!enableToast) {
            console.log(`No toast after Enable (expected "Alert enabled" or "The rule condition is already met"): FAIL${alertPage.newLabels && alertPage.newLabels.length ? ` - new text seen: ${alertPage.newLabels.map(l => `"${l}"`).join(', ')}` : ''}`);
        } else if (conditionAlreadyMet) {
            // LTP is still past the alert value - the app refuses to re-arm it.
            console.log(`Condition failed (LTP still ${LESSER ? 'below' : 'above'} ${currentValue.toFixed(2)}) - "The rule condition is already met" toast shown ("${enableToast}"): PASS`);
        } else {
            console.log(`Condition satisfied - "Alert enabled" toast shown ("${enableToast}"): PASS`);
        }
        await alertPage.pause(1000);
        if (!(await alertPage.isAlertsScreenOpen(3000))) {
            await driver.back();
            await alertPage.pause(1000);
        }
        const afterEnable = await alertPage.findAlertRow(rowSymbol, [currentValue], 2);
        if (enableToast) {
            const expected = conditionAlreadyMet ? 'Disabled' : 'Enabled';
            console.log(`Alert state after Enable${afterEnable ? ` (Status: ${afterEnable.status})` : ''} - expected ${expected}: ${verdict(!!afterEnable && afterEnable.status.toLowerCase() === expected.toLowerCase())}`);
        }
        if (!afterEnable) throw new Error(`FAIL: alert for ${rowSymbol} at ${currentValue.toFixed(2)} not found after Enable`);

        tc(18, 'Clicking the alert, then Delete, and verifying the alert is removed...');
        details = await alertPage.openAlertDetails(afterEnable);
        console.log(`Delete button displayed: ${verdict(!!details.delete)}`);
        if (!details.delete) throw new Error('FAIL: Delete button not found on the alert details');
        const del = await alertPage.deleteAlertFromDetails(details);
        console.log(`"Delete Alert" confirmation displayed: ${verdict(del.confirmShown)}`);
        if (!del.confirmed) throw new Error('FAIL: Delete confirmation button not found');
        console.log(`"Alert deleted" toast shown${del.toast ? ` ("${del.toast}")` : ''}: ${verdict(!!del.toast)}`);
        if (!del.toast && alertPage.newLabels && alertPage.newLabels.length) console.log(`  New text seen after Delete: ${alertPage.newLabels.map(l => `"${l}"`).join(', ')}`);
        await alertPage.pause(1500);
        if (!(await alertPage.isAlertsScreenOpen(3000))) {
            await driver.back();
            await alertPage.pause(1000);
        }
        const stillListed = await alertPage.findAlertRow(rowSymbol, [currentValue], 1);
        console.log(`Alert for ${rowSymbol} at ${currentValue.toFixed(2)} removed from the Alerts screen: ${verdict(!stillListed)}`);
    } catch (err) {
        console.error('Test failed:', err.message);
        console.error(err.stack);
    } finally {
        await DriverManager.closeDriver();

        const failedTCs = getFailedTCs(entries);
        if (failedTCs.length) {
            console.log('\n=== Failed Test Cases ===');
            failedTCs.forEach(f => {
                console.log(`${f.tc}:`);
                f.messages.forEach(m => console.log(`  - ${m}`));
            });
        } else {
            console.log('\nAll test cases passed.');
        }
    }
}

run();
