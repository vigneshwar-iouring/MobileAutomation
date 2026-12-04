const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const BasePage = require('./BasePage');

// Quote -> Add Alert -> Set Alert -> Create Alert, the in-app notification prompt (Cancel / Turn On)
// and the app's notification page in device Settings, and the
// price-alert notification in the system shade. DriverManager stack (pages/Alerts/AlertsPage.js
// is the WDIO-only equivalent and can't be used from tests/*.test.js).
//
// Quote (ui_dumps/r35_quote_expanded.xml, portfolio_quote_half.xml):
//   full Quote "Add Alert, Double tap to create a price alert." |
//   half Quote "Add Alerts, Double tap to create alert for this stock"
// Set Alert (ui_dumps/portfolio_add_alert.xml):
//   "Back, Double tap to go back" | "Set Alert" | "APOLLOTYRE" | "APOLLO TYRES LTD" |
//   "Last traded price for APOLLOTYRE: 420.70, change is 2.85 (0.68 percent)., ..." |
//   "Alert me if selector. Current selection: Last Traded Price., ..." |
//   "Is selector. Current selection: Greater than or Equal to., ..." |
//   EditText #1 Value (prefilled with the LTP) | EditText #2 Or Percentage | EditText #3 Note |
//   "Create Alert, Double tap to set alert"
const APP_NAME = /globe\s*capital/i;
const ADD_ALERT = /^Add Alerts?,/i;
const LTP_LINE = /^Last traded price for (.+?):\s*(-?[\d,]+(?:\.\d+)?),\s*change is\s*(-?[\d,]+(?:\.\d+)?)\s*\((-?[\d.]+)\s*percent\)/i;

const normSymbol = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// "Is" condition dropdown options, e.g. "Greater than or Equal to" (an option's content-desc may
// carry a ", Double tap ..." suffix, stripped before matching).
const CONDITION_OPTION = /^(Greater|Less(?:er)?) than(?: or Equal to)?$/i;

// In-app "turn on notifications" prompt shown on Create Alert while notifications are off.
const PROMPT_CANCEL = /^Cancel\b/i;
const PROMPT_TURN_ON = /^Turn On\b/i;

const decode = s => s.replace(/&#10;/g, '\n').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Every non-empty text / content-desc in a page source, with its node's bounds.
function parseLabels(src) {
    const out = [];
    for (const tag of src.match(/<[\w.]+[^>]*>/g) || []) {
        const b = tag.match(/bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/);
        if (!b) continue;
        for (const m of tag.matchAll(/\s(?:text|content-desc)="([^"]+)"/g)) {
            out.push({ label: decode(m[1]).trim(), x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4] });
        }
    }
    return out;
}

// { cancel, turnOn, message } when both prompt buttons are on screen, else null.
function promptFrom(labels) {
    const cancel = labels.find(n => PROMPT_CANCEL.test(n.label));
    const turnOn = labels.find(n => PROMPT_TURN_ON.test(n.label));
    if (!cancel || !turnOn) return null;
    const message = labels.map(n => n.label).filter(l => /notification/i.test(l) && !PROMPT_TURN_ON.test(l)).join(' | ') || null;
    return { cancel, turnOn, message };
}

class PriceAlertPage extends BasePage {
    // Saves the current screen's page source to ui_dumps/<name>.xml (same as PortfolioPage's).
    async dumpPageSource(name) {
        try {
            const src = await this.driver.getPageSource();
            const file = path.join(__dirname, '..', 'ui_dumps', `${name}.xml`);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, src);
            console.log(`Saved UI dump: ui_dumps/${name}.xml`);
        } catch (e) {
            console.log(`Could not save UI dump ${name}: ${e.message}`);
        }
    }

    // Taps Add Alert(s) on the open Quote; expands a half Quote once if the button isn't shown.
    async tapAddAlertOnQuote() {
        let btn = (await this.getDescribedElements()).find(n => ADD_ALERT.test(n.desc));
        if (!btn) {
            await this.swipeUpToExpandQuote();
            await this.pause(1000);
            btn = (await this.getDescribedElements()).find(n => ADD_ALERT.test(n.desc));
        }
        if (!btn) return false;
        await this.tapNode(btn);
        await this.pause(1500);
        return true;
    }

    // { open, symbol, company, ltpSymbol, ltp, change, changePct, condition, descs }
    async readSetAlertScreen(timeout = 10000) {
        let descs = [];
        try {
            await this.driver.waitUntil(async () => {
                descs = (await this.getDescribedElements()).map(n => n.desc.trim());
                return descs.includes('Set Alert') && descs.some(d => LTP_LINE.test(d));
            }, { timeout, interval: 500 });
        } catch (_) {
            return { open: descs.includes('Set Alert'), descs };
        }
        const m = descs.map(d => d.match(LTP_LINE)).find(Boolean);
        const title = descs.indexOf('Set Alert');
        // An index (Nifty 50) has no company-name label - the LTP line follows the symbol directly.
        const company = descs[title + 2] && !LTP_LINE.test(descs[title + 2]) ? descs[title + 2] : null;
        const num = v => parseFloat(String(v).replace(/,/g, ''));
        const cond = descs.map(d => d.match(/^Is selector\. Current selection: (.+?)\.,/i)).find(Boolean);
        return {
            open: true,
            descs,
            // The symbol and company name are the two plain labels right after the title.
            symbol: descs[title + 1] || null,
            company,
            ltpSymbol: m[1].trim(),
            ltpText: m[2],
            ltp: num(m[2]),
            change: num(m[3]),
            changePct: num(m[4]),
            condition: cond ? cond[1] : null,
        };
    }

    // ---- "Is" condition selector ----
    async openConditionSelector() {
        const sel = (await this.getDescribedElements()).find(n => /^Is selector\./i.test(n.desc));
        if (!sel) return false;
        await this.tapNode(sel);
        await this.pause(1200);
        return true;
    }

    // Distinct options shown by the open "Is" dropdown: [{ name, node }].
    async readConditionOptions() {
        const labels = parseLabels(await this.driver.getPageSource());
        const seen = new Map();
        for (const n of labels) {
            const name = n.label.split(',')[0].trim();
            if (CONDITION_OPTION.test(name) && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), { name, node: n });
        }
        return [...seen.values()];
    }

    // Taps the option named `name` and returns the selector's "Current selection" afterwards.
    async selectCondition(name) {
        const option = (await this.readConditionOptions()).find(o => o.name.toLowerCase() === name.toLowerCase());
        if (!option) return null;
        await this.tapNode(option.node);
        await this.pause(1000);
        return this.getSelectedCondition();
    }

    async getSelectedCondition() {
        const sel = (await this.getDescribedElements()).find(n => /^Is selector\./i.test(n.desc));
        const m = sel && sel.desc.match(/Current selection: (.+?)\.,/i);
        return m ? m[1].trim() : null;
    }

    async getEditTexts() {
        return this.driver.$$('//android.widget.EditText');
    }

    // Replaces EditText #`index` (0 Value, 1 Or Percentage) with `value` using real key events -
    // Compose can accept setValue()/clearValue() without the form state changing (see
    // OrderPadPage.setPrice). Returns { value, percentage } read back from the two fields.
    async enterField(index, value) {
        const fields = await this.getEditTexts();
        if (fields.length <= index) throw new Error(`EditText #${index + 1} not found on the alert form`);
        await fields[index].click();
        await this.pause(500);
        const current = (await fields[index].getText()) || '';
        await this.driver.pressKeyCode(123); // MOVE_END
        for (let i = 0; i < current.length + 2; i++) await this.driver.pressKeyCode(67); // DEL
        // A negative value (Lesser-condition percentage, e.g. -0.01): `adb shell input text -0.01`
        // can be read as an option, so the minus goes in as KEYCODE_MINUS and the digits as text.
        let text = String(value);
        if (text.startsWith('-')) {
            await this.driver.pressKeyCode(69); // MINUS
            text = text.slice(1);
        }
        this.adbTypeText(text);
        await this.pause(800);
        const after = await this.getEditTexts();
        return {
            value: after[0] ? await after[0].getText() : null,
            percentage: after[1] ? await after[1].getText() : null,
        };
    }

    async enterAlertValue(value) { return this.enterField(0, value); }
    async enterAlertPercentage(percent) { return this.enterField(1, percent); }

    // Polls the page source for a text / content-desc matching `regex` (toasts leave the tree in
    // well under a second). Returns the decoded text, or null on timeout; the matched node (with
    // its bounds) is kept in this.lastToast. Short labels that appeared during the poll but were
    // not in `before` (a label list taken before the action) are kept in this.newLabels - on a
    // miss they show what the toast actually said.
    async captureToast(regex, timeout = 4000, interval = 150, before = null) {
        const deadline = Date.now() + timeout;
        const known = new Set((before || []).map(n => n.label));
        const fresh = new Set();
        this.lastToast = null;
        this.newLabels = [];
        while (Date.now() < deadline) {
            const labels = parseLabels(await this.driver.getPageSource().catch(() => ''));
            const hit = labels.find(n => regex.test(n.label));
            if (hit) {
                this.lastToast = hit;
                return hit.label;
            }
            if (before) labels.filter(n => !known.has(n.label) && n.label.length <= 120).forEach(n => fresh.add(n.label));
            this.newLabels = [...fresh];
            await this.pause(interval);
        }
        return null;
    }

    // Where the last captured toast sat: 'bottom' / 'top' half of the screen, or null when its node
    // reports no bounds (a system Toast is often [0,0][0,0] in the tree).
    async lastToastPosition() {
        const t = this.lastToast;
        if (!t || (t.y1 === 0 && t.y2 === 0)) return null;
        const { height } = await this.driver.getWindowSize();
        return (t.y1 + t.y2) / 2 > height / 2 ? 'bottom' : 'top';
    }

    // Hides the keyboard (it covers the form's bottom button and Compose drops a covered button from
    // the tree), taps the described button matching `buttonRegex`, and captures a toast matching
    // `toastRegex`. Returns { tapped, message }.
    async tapButtonAndCaptureToast(buttonRegex, toastRegex, toastTimeout = 4000) {
        try { if (await this.driver.isKeyboardShown()) await this.driver.hideKeyboard(); } catch (_) { }
        await this.pause(800);
        const btn = (await this.getDescribedElements()).find(n => buttonRegex.test(n.desc.trim()));
        if (!btn) return { tapped: false, message: null };
        const before = parseLabels(await this.driver.getPageSource().catch(() => ''));
        await this.tapNode(btn);
        const message = await this.captureToast(toastRegex, toastTimeout, 150, before);
        return { tapped: true, message, newLabels: this.newLabels };
    }

    async tapCreateAlert(toastRegex = /alert/i, toastTimeout = 4000) {
        return this.tapButtonAndCaptureToast(/^Create Alert\b/i, toastRegex, toastTimeout);
    }

    // ---- Alerts screen (hamburger menu -> Alerts), ui_dumps/portfolio_alerts.xml ----
    //   "Back, Double tap to go back" | "Alerts" |
    //   "VODAFONE IDEA LIMITED\nIDEA\nNSE\nLast traded price for IDEA: 11.91, ..." |
    //   "Alert condition for IDEA: Last Traded Price Lesser than 12.30. Triggered at 2026-11-18
    //    09:08:04. Status: Disabled., Double tap to view alert details and actions" |
    //   "Add Alert, Double tap to search and add a new alert"
    // Rows not yet triggered say "Created at ..." (pages/Alerts/AlertsPage.js).
    async openAlertsFromHamburger() {
        const ham = (await this.getDescribedElements()).find(n => /^Hamburger menu/i.test(n.desc));
        if (!ham) return false;
        await this.tapNode(ham);
        await this.pause(1500);
        const isItem = n => /^(?:Price )?Alerts(?:\n|,|$)/i.test(n.desc.trim());
        if (!(await this.getDescribedElements()).some(isItem)) {
            await this.dumpPageSource('alerts_hamburger_menu');
            return false;
        }
        await this.pause(600); // drawer slide-in, so the tap lands where the item ends up
        await this.tapNode((await this.getDescribedElements()).find(isItem));
        return this.isAlertsScreenOpen();
    }

    async isAlertsScreenOpen(timeout = 8000) {
        try {
            await this.driver.waitUntil(async () => {
                const descs = (await this.getDescribedElements()).map(n => n.desc.trim());
                return descs.includes('Alerts') && descs.some(d => /^Alert condition for |^Add Alert\b/i.test(d));
            }, { timeout, interval: 500 });
            return true;
        } catch (_) {
            return false;
        }
    }

    // Every "Alert condition for ..." sentence in a node's content-desc. The sentence can start the
    // desc (ui_dumps/portfolio_alerts.xml) or sit inside one merged desc after the symbol header -
    // "Nifty 50\nNifty 50\nNSE\nLast traded price ...\nAlert condition for Nifty 50: Last Traded
    // Price Greater than or Equal to 25,626.50. Created at 2026-12-03 15:27:23. Status: Enabled.,
    // Displays market price info ...\nDouble tap to view alert details and actions"
    // (ui_dumps/alerts_list.xml, live 2026-12-03). Each is { symbol, field, condition, value,
    // when: 'Created'|'Triggered', at: 'YYYY-MM-DD HH:MM:SS', status, desc, node }.
    static parseAlertRows(node) {
        const re = /Alert condition for (.+?): (.+?) ((?:Greater|Less(?:er)?) than(?: or Equal to)?) (-?[\d,]+(?:\.\d+)?)\.\s*(Created|Triggered)(?: at|:)?\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\.?\s*Status:\s*(Enabled|Disabled)/gi;
        return [...node.desc.matchAll(re)].map(m => ({
            symbol: m[1].trim(), field: m[2].trim(), condition: m[3], value: parseFloat(m[4].replace(/,/g, '')),
            when: m[5], at: m[6], status: m[7], desc: m[0], node,
        }));
    }

    static parseAlertRow(node) {
        return PriceAlertPage.parseAlertRows(node)[0] || null;
    }

    async readAlertRows() {
        return (await this.getDescribedElements())
            .filter(n => /Alert condition for /i.test(n.desc))
            .flatMap(n => {
                const rows = PriceAlertPage.parseAlertRows(n);
                return rows.length ? rows : [{ desc: n.desc, node: n, unparsed: true }];
            });
    }

    // The row for `symbol` whose value is one of `values`, scrolling down then back up if needed.
    async findAlertRow(symbol, values, maxScrolls = 6) {
        const want = values.map(Number);
        const match = rows => rows.find(r => !r.unparsed && normSymbol(r.symbol) === normSymbol(symbol) && want.some(v => Math.abs(r.value - v) < 0.001));
        const directions = [...Array(maxScrolls).fill('down'), ...Array(maxScrolls * 2).fill('up')];
        let row = match(await this.readAlertRows());
        for (const dir of directions) {
            if (row) break;
            await this.swipe(dir);
            await this.pause(800);
            row = match(await this.readAlertRows());
        }
        return row || null;
    }

    // ---- Alert details sheet (tap a row): Disable/Enable, Edit, Delete ----
    static detailButtons(labels) {
        const find = re => labels.find(n => re.test(n.label.split(',')[0].trim()));
        return {
            toggle: find(/^(?:Disable|Enable)d?(?: Alert)?$/i),
            edit: find(/^Edit(?: Alert)?$/i),
            delete: find(/^Delete(?: Alert)?$/i),
        };
    }

    // Taps the row and waits for its details sheet. Returns { open, toggle, edit, delete } where each
    // button is { label, ...bounds } or undefined.
    async openAlertDetails(row, timeout = 6000) {
        await this.tapNode(row.node);
        const deadline = Date.now() + timeout;
        let buttons = {};
        while (Date.now() < deadline) {
            await this.pause(500);
            buttons = PriceAlertPage.detailButtons(parseLabels(await this.driver.getPageSource().catch(() => '')));
            if (buttons.toggle && buttons.edit && buttons.delete) break;
        }
        return { open: !!(buttons.toggle || buttons.edit || buttons.delete), ...buttons };
    }

    // Details sheet's DELETE -> native "Delete Alert" confirm dialog (Delete / Cancel, per
    // pages/Alerts/AlertsPage.js) -> Delete. Returns { confirmShown, confirmed, toast }.
    // "Delete" is matched case-sensitively so the sheet's own "DELETE" isn't tapped again.
    async deleteAlertFromDetails(details, toastRegex = /alert deleted|deleted/i, toastTimeout = 6000) {
        if (!details.delete) return { confirmShown: false, confirmed: false, toast: null };
        await this.tapNode(details.delete);
        let confirm = null, heading = false;
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            await this.pause(400);
            const labels = parseLabels(await this.driver.getPageSource().catch(() => ''));
            heading = labels.some(n => /^Delete Alert$/i.test(n.label.trim()));
            confirm = labels.find(n => n.label.split(',')[0].trim() === 'Delete');
            if (confirm) break;
        }
        if (!confirm) return { confirmShown: heading, confirmed: false, toast: null };
        const before = parseLabels(await this.driver.getPageSource().catch(() => ''));
        await this.tapNode(confirm);
        const toast = await this.captureToast(toastRegex, toastTimeout, 150, before);
        return { confirmShown: true, confirmed: true, toast };
    }

    async isEditAlertScreenOpen(timeout = 8000) {
        try {
            await this.driver.waitUntil(async () => (await this.getDescribedElements()).some(n => /^Modify Alert\b/i.test(n.desc.trim())), { timeout, interval: 500 });
            return true;
        } catch (_) {
            return false;
        }
    }

    // Taps Create Alert and watches for either a toast matching `toastRegex` or the in-app
    // notification prompt (Cancel + Turn On). Returns { tapped, toast, prompt }.
    async tapCreateAlertAndWatch(toastRegex, timeout = 5000) {
        try { if (await this.driver.isKeyboardShown()) await this.driver.hideKeyboard(); } catch (_) { }
        await this.pause(800);
        const btn = (await this.getDescribedElements()).find(n => /^Create Alert\b/i.test(n.desc));
        if (!btn) return { tapped: false, toast: null, prompt: null };
        await this.tapNode(btn);
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            const labels = parseLabels(await this.driver.getPageSource().catch(() => ''));
            const toast = labels.find(n => toastRegex.test(n.label));
            if (toast) return { tapped: true, toast: toast.label, prompt: null };
            const prompt = promptFrom(labels);
            if (prompt) return { tapped: true, toast: null, prompt };
            await this.pause(150);
        }
        return { tapped: true, toast: null, prompt: null };
    }

    async isPromptShown() {
        return !!promptFrom(parseLabels(await this.driver.getPageSource().catch(() => '')));
    }

    // ---- Device Settings: the app's notification page (opened by the prompt's Turn On) ----
    async getCurrentPackage() {
        try { return await this.driver.getCurrentPackage(); } catch (_) { return null; }
    }

    async waitForPackage(pkg, timeout = 8000) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if ((await this.getCurrentPackage()) === pkg) return true;
            await this.pause(500);
        }
        return false;
    }

    // Turns on the page's first switch (the main "All <app> notifications" / "Show notifications"
    // toggle). Returns { found, before, after } as booleans.
    async enableNotificationToggle() {
        const switches = await this.driver.$$('//android.widget.Switch');
        if (!switches.length) return { found: false, before: null, after: null };
        const isOn = async () => (await switches[0].getAttribute('checked')) === 'true';
        const before = await isOn();
        if (!before) {
            await switches[0].click();
            await this.pause(1200);
        }
        return { found: true, before, after: await isOn() };
    }

    // Back out of Settings until the app is in front again (activateApp as a last resort).
    async returnToApp(appPackage, maxBackPresses = 3) {
        for (let i = 0; i < maxBackPresses; i++) {
            if ((await this.getCurrentPackage()) === appPackage) return true;
            await this.driver.back();
            await this.pause(1500);
        }
        if ((await this.getCurrentPackage()) === appPackage) return true;
        await this.driver.activateApp(appPackage);
        await this.pause(2000);
        return (await this.getCurrentPackage()) === appPackage;
    }

    async isSetAlertScreenOpen(timeout = 3000) {
        try {
            await this.driver.waitUntil(async () => (await this.getDescribedElements()).some(n => n.desc.trim() === 'Set Alert'), { timeout, interval: 500 });
            return true;
        } catch (_) {
            return false;
        }
    }

    // POST_NOTIFICATIONS grant state from `dumpsys package`: true / false, or null when the device
    // doesn't have that runtime permission (Android < 13) or adb can't be read.
    isNotificationPermissionGranted(appPackage = 'com.iouring.globecapital') {
        try {
            const out = execFileSync('adb', ['-s', this.getDeviceUdid(), 'shell', 'dumpsys', 'package', appPackage], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
            const m = out.match(/android\.permission\.POST_NOTIFICATIONS: granted=(true|false)/);
            return m ? m[1] === 'true' : null;
        } catch (_) {
            return null;
        }
    }

    // Notifications the app has posted, read from `dumpsys notification --noredact` - exact and
    // independent of the shade's layout. A price alert (live, 2026-12-04):
    //   NotificationRecord(... pkg=com.iouring.globecapital ... channel=general ...)
    //     when=1796360878454
    //     android.title=String (Price Alert)
    //     android.text=String (Alert Nifty 50 is triggered with condition LTP >= 25715.54,
    //                          Currently LTP is 25715.60.)
    // Returns [{ title, text, when }] (when = device epoch ms), de-duplicated.
    readPostedNotifications(appPackage = 'com.iouring.globecapital') {
        let out = '';
        try {
            out = execFileSync('adb', ['-s', this.getDeviceUdid(), 'shell', 'dumpsys', 'notification', '--noredact'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        } catch (_) {
            return [];
        }
        const seen = new Set();
        return out.split(/NotificationRecord\(/).slice(1)
            .filter(b => b.includes(`pkg=${appPackage} `))
            .map(b => {
                const get = k => ((b.match(new RegExp(`android\\.${k}=String \\((.*)\\)\\s*$`, 'm')) || [])[1] || '').trim();
                return { title: get('title'), text: get('bigText') || get('text'), when: Number((b.match(/\bwhen=(\d+)/) || [])[1]) || null };
            })
            .filter(n => (n.title || n.text) && !seen.has(`${n.when}|${n.text}`) && seen.add(`${n.when}|${n.text}`));
    }

    // Opens the shade and checks the alert as the user sees it: the app name and the notification's
    // title/text. Saves the shade as ui_dumps/<dumpName>.xml and closes it.
    // Returns { appNameShown, textShown, labels }.
    // A collapsed notification with a title hides the app name (only "Price Alert • now" + text -
    // ui_dumps/alerts_notification_shade_NIFTY50.xml, 2026-12-04 with two alerts in the shade), so if
    // "Globe Capital" isn't shown, the notification's own Expand button (the first "Expand" after its
    // text) is tapped and the shade re-read.
    async verifyNotificationInShade(notification, dumpName) {
        await this.driver.openNotifications();
        await this.pause(2000);
        const probe = (notification.text || '').slice(0, 25);
        let nodes = parseLabels(await this.driver.getPageSource().catch(() => ''));
        let expanded = false;
        if (!nodes.some(n => APP_NAME.test(n.label))) {
            const at = nodes.findIndex(n => probe && n.label.includes(probe));
            const expand = at >= 0 ? nodes.slice(at + 1).find(n => /^Expand$/i.test(n.label)) : null;
            if (expand) {
                await this.tapNode(expand);
                await this.pause(1500);
                nodes = parseLabels(await this.driver.getPageSource().catch(() => ''));
                expanded = true;
            }
        }
        const labels = nodes.map(n => n.label);
        await this.dumpPageSource(dumpName);
        const result = {
            appNameShown: labels.some(l => APP_NAME.test(l)),
            textShown: !!probe && labels.some(l => l.includes(probe)),
            expanded,
            labels,
        };
        await this.closeNotificationShade();
        return result;
    }

    async closeNotificationShade() {
        await this.driver.back();
        await this.pause(1000);
    }

    // Polls the app's posted notifications until one posted after `sinceMs` names `symbol` and one of
    // the alert `values` (with or without thousands separators). Returns { notification, waitedMs }
    // - notification ({ title, text, when }) is null on timeout. Each poll also sends one Appium
    // command, so the session's 60s newCommandTimeout never lapses while waiting.
    async waitForAlertNotification({ symbol, value, values, sinceMs = 0, timeoutMs, pollMs = 15000 }) {
        const start = Date.now();
        const forms = (values || [value]).map(Number).flatMap(v => [v.toFixed(2), v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })]);
        const sym = normSymbol(symbol);
        let polls = 0;
        while (true) {
            polls++;
            const notes = this.readPostedNotifications();
            const hit = notes.find(n => (!n.when || n.when >= sinceMs)
                && normSymbol(`${n.title} ${n.text}`).includes(sym)
                && forms.some(f => `${n.title} ${n.text}`.includes(f)));
            if (hit) return { notification: hit, waitedMs: Date.now() - start };
            await this.getCurrentPackage(); // keep-alive
            const elapsed = Date.now() - start;
            if (elapsed + pollMs > timeoutMs) {
                if (notes.length) console.log(`Globe Capital notifications posted at timeout: ${notes.map(n => `"${n.title}: ${n.text}"`).join(' || ')}`);
                return { notification: null, waitedMs: elapsed };
            }
            if (polls % 8 === 0) console.log(`Still waiting for the ${symbol} alert (${Math.round(elapsed / 60000)} min)...`);
            await this.pause(pollMs);
        }
    }
}

PriceAlertPage.normSymbol = normSymbol;

module.exports = PriceAlertPage;
