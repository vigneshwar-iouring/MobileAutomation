const BasePage = require('./BasePage');

// NAV dates read like "31-07-2026" - DD-MM-YYYY.
function parseNavDate(text) {
    const m = text.trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (!m) return null;
    return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
}

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

// NFO dates read like "17th Aug 2026" - day + ordinal suffix + month abbreviation + year.
function parseNfoDate(text) {
    const m = text.trim().match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\s+(\d{4})$/);
    if (!m) return null;
    const month = MONTHS[m[2].slice(0, 3).toUpperCase()];
    if (month === undefined) return null;
    return new Date(Number(m[3]), month, Number(m[1]));
}

// "NFO will close in 13 days" / "...close today" / "...close tomorrow" -> number of days.
function parseRemainingDaysText(text) {
    if (/close today/i.test(text)) return 0;
    if (/close tomorrow/i.test(text)) return 1;
    const m = text.match(/close in (\d+) days?/i);
    return m ? Number(m[1]) : null;
}

// The Capital Gain Report's "Choose Financial Year" field reads like "Apr 2026-Mar 2027" - India's
// financial year always runs April to March, so the expected label for any date is computable
// directly rather than needing to parse+compare a range.
function getExpectedFinancialYearLabel(referenceDate = new Date()) {
    const year = referenceDate.getFullYear();
    const fyStartYear = referenceDate.getMonth() >= MONTHS.APR ? year : year - 1;
    return `Apr ${fyStartYear}-Mar ${fyStartYear + 1}`;
}

function daysBetween(from, to) {
    const oneDayMs = 24 * 60 * 60 * 1000;
    return Math.round((to.getTime() - from.getTime()) / oneDayMs);
}

// The Home tab's portfolio summary is one merged content-desc, e.g.:
// "Mutual Funds Portfolio Summary.\nCurrent\n₹6790.00\nInvestment\n₹6513.00\nExtended Internal
// Rate of Return: 20.49%.\nTotal Return\nAmount: ₹277.00. Return percentage: 4.\nDAY Return %\n
// Amount: ₹17.76. Return percentage: 0.26.\nExport portfolio button., Double tap to download..."
function parsePortfolioSummary(text) {
    const currentMatch = text.match(/Current\n₹?([\d,]+\.?\d*)/);
    const investmentMatch = text.match(/Investment\n₹?([\d,]+\.?\d*)/);
    const xirrMatch = text.match(/Extended Internal Rate of Return:\s*(-?[\d.]+%)/);
    // Return percentage capture excludes the trailing "." - that's the sentence's own full stop
    // (e.g. "Return percentage: 4."), not part of the number, and [\d.]+ would otherwise swallow it.
    // A leading "-" sits right after the ₹ symbol on a down day/loss (e.g. "₹-11.71", "-0.17") -
    // both captures allow for it, since a plain [\d,]+ would fail to match at all on a loss and
    // silently fall through to null instead of reporting the negative value.
    const totalReturnMatch = text.match(/Total Return\nAmount:\s*₹?(-?[\d,]+\.?\d*)\.\s*Return percentage:\s*(-?\d+(?:\.\d+)?)/);
    const dayReturnMatch = text.match(/DAY Return %\nAmount:\s*₹?(-?[\d,]+\.?\d*)\.\s*Return percentage:\s*(-?\d+(?:\.\d+)?)/);

    return {
        Current: currentMatch ? `₹${currentMatch[1]}` : null,
        Investment: investmentMatch ? `₹${investmentMatch[1]}` : null,
        'Total Return': totalReturnMatch ? `₹${totalReturnMatch[1]} (${totalReturnMatch[2]}%)` : null,
        'Day Return %': dayReturnMatch ? `₹${dayReturnMatch[1]} (${dayReturnMatch[2]}%)` : null,
        XIRR: xirrMatch ? xirrMatch[1] : null,
    };
}

class MutualFundsPage extends BasePage {
    constructor(driver) {
        super(driver);
        // Bottom floating nav - persists across screens (Watchlist/Market/Orders/Portfolio also
        // sit here), so it's present whether or not Mutual Funds is already open.
        this.mutualFundsNavButton = 'android=new UiSelector().description("Mutual Funds")';
        // Only the Mutual Funds screen itself has a Home/Explore/Portfolio/Accounts tab strip -
        // its presence is what tells "already on this screen" apart from "on some other tab".
        this.homeTab = 'android=new UiSelector().descriptionContains("Home")';
        // "Tab 3 of 4" is as distinctive for Portfolio as "Tab 1 of 4" is for Home - a plain
        // descriptionContains("Portfolio") would also match the bottom floating nav's own
        // "Portfolio" button and the "Mutual Funds Portfolio Summary" card.
        this.portfolioTab = 'android=new UiSelector().descriptionContains("Tab 3 of 4")';
        // Same disambiguation reasoning as portfolioTab above - "Tab 4 of 4" is unique to this tab.
        this.accountsTab = 'android=new UiSelector().descriptionContains("Tab 4 of 4")';
        this.reportsMenuButton = 'android=new UiSelector().description("Reports button., Double tap to go to Reports page")';
        this.reportsHeader = 'android=new UiSelector().description("Reports")';
        this.downloadButton = 'android=new UiSelector().description("DOWNLOAD")';
        this.orderBookMenuButton = 'android=new UiSelector().description("Order Book button., Double tap to go to Order Book page")';
        this.orderBookHeader = 'android=new UiSelector().description("Order Book")';
        this.bankMenuButton = 'android=new UiSelector().description("Bank button., Double tap to go to Bank page")';
        this.banksHeader = 'android=new UiSelector().description("Banks")';
        this.autopayMenuButton = 'android=new UiSelector().description("Auto Pay button., Double tap to go to Auto Pay page")';
        this.autopayHeader = 'android=new UiSelector().description("Autopay")';
        this.portfolioSummary = 'android=new UiSelector().descriptionContains("Mutual Funds Portfolio Summary")';
        this.activeSipsTile = 'android=new UiSelector().descriptionContains("Active SIPs")';
        // Fund cards on the Portfolio page (below the Active SIPs tile) are, unlike Manage SIP's
        // cards, genuinely clickable=true - a plain click opens the holding detail bottom sheet.
        this.portfolioFundCard = 'android=new UiSelector().descriptionContains("Invest Amount")';
        this.actionsButton = 'android=new UiSelector().descriptionContains("Actions button")';
        this.redeemFundOption = 'android=new UiSelector().description("Redeem Fund")';
        this.switchFundOption = 'android=new UiSelector().description("Switch Fund")';
        this.transactionDetailsOption = 'android=new UiSelector().description("Transaction Details")';
        this.fundOverviewOption = 'android=new UiSelector().description("Fund Overview")';

        // Every fund card in a collection list (Handpick Collections, Peer Comparison, etc.) ends
        // its content-desc the same way - "<Name>. Categories: ...% ., Double tap to view details."
        this.fundCard = 'android=new UiSelector().descriptionContains("Double tap to view details")';

        // The fund detail screen has TWO "Return period button" elements - this one (exact text)
        // belongs to the NAV/Annualised summary box; the other, further down, belongs to Peer
        // Comparison and reads "...Currently showing X Year Return values..." instead.
        this.annualisedReturnPeriodButton = 'android=new UiSelector().description("Return period button., Double tap to show return period options.")';

        this.handpickCollectionsLabel = 'android=new UiSelector().description("Handpick Collections")';
        this.searchButton = 'android=new UiSelector().descriptionContains("Search button")';
        // The search field (and, on a different screen, the order pad's amount field) has no
        // content-desc of its own (just a hint) and is the only EditText on its screen, so
        // className is the only selector that reaches either one.
        this.searchInput = 'android=new UiSelector().className("android.widget.EditText")';
        this.amountInput = 'android=new UiSelector().className("android.widget.EditText")';

        this.nfoBanner = 'android=new UiSelector().descriptionContains("Invest in New Fund Offering")';
        // NFO cards are the only cards on their list screen carrying "Open Date" - regular fund
        // cards elsewhere end in "Double tap to view details" instead.
        this.nfoCard = 'android=new UiSelector().descriptionContains("Open Date")';
        this.oneTimeButton = 'android=new UiSelector().descriptionContains("One Time button")';
        this.startSipButton = 'android=new UiSelector().descriptionContains("Start Systematic Investment Plan button")';
        this.submitButton = 'android=new UiSelector().description("SUBMIT")';

        this.exploreTab = 'android=new UiSelector().descriptionContains("Explore")';
        this.categorySolutionsLabel = 'android=new UiSelector().description("Category Solutions")';
        // Each card reads "<Name> category. <description>.. Available: <N> funds.}, Double tap to
        // show the tags in this category." - " category." is a distinctive, stable substring.
        this.categorySolutionsCard = 'android=new UiSelector().descriptionContains("category.")';
        this.categorySolutionsCardRegex = /category\./;
        this.categoryTag = 'android=new UiSelector().descriptionContains("Double tap to view funds under this tag")';
        this.addFilterButton = 'android=new UiSelector().descriptionContains("Add filter button")';
        this.localSearchBar = 'android=new UiSelector().description("Search bar., Double tap to search from funds listed below.")';
    }

    async isOnMutualFundsScreen(timeout = 1500) {
        // "Tab 1 of 4" (Home/Explore/Portfolio/Accounts) is unique to the Mutual Funds screen's own
        // tab strip - literal-newline description() matches proved unreliable through the
        // UiAutomator2 driver (see NewsPage), so this sticks to a plain substring match instead.
        return await this.isElementVisible('android=new UiSelector().descriptionContains("Tab 1 of 4")', timeout);
    }

    // Only taps the bottom nav's "Mutual Funds" button when some other screen is active - tapping
    // it while already on Mutual Funds is harmless in itself, but the instruction explicitly wants
    // it skipped in that case.
    async openMutualFunds(timeout = 8000) {
        if (await this.isOnMutualFundsScreen()) {
            console.log('Already on Mutual Funds screen - skipping bottom nav tap');
            return;
        }
        await this.click(this.mutualFundsNavButton, timeout);
        console.log('Clicked Mutual Funds in bottom navigation');
    }

    async clickHomeTab(timeout = 5000) {
        await this.click(this.homeTab, timeout);
        console.log('Clicked Home tab');
    }

    async clickPortfolioTab(timeout = 5000) {
        await this.click(this.portfolioTab, timeout);
        console.log('Clicked Portfolio tab');
    }

    async clickAccountsTab(timeout = 5000) {
        await this.click(this.accountsTab, timeout);
        console.log('Clicked Accounts tab');
    }

    async clickReportsMenu(timeout = 5000) {
        await this.click(this.reportsMenuButton, timeout);
        console.log('Clicked Reports menu button');
    }

    async getReportsHeader(timeout = 5000) {
        const el = await this.findElement(this.reportsHeader, timeout);
        return ((await el.getAttribute('content-desc')) || '').trim();
    }

    // Each report option renders as a collapsible section reading "<Name>, Collapsed" or
    // "<Name>, Expanded" - the trailing state is stripped off to get just the report name.
    async getReportOptions() {
        const nodes = await this.getDescribedElements();
        return nodes
            .filter(n => /Report, (Collapsed|Expanded)$/.test(n.desc.trim()))
            .map(n => n.desc.split(',')[0].trim());
    }

    // Tapping a report's row toggles it open/closed in place, same as a category card - clicking
    // again on an already-expanded report collapses it.
    async clickReportOption(name, timeout = 5000) {
        await this.click(`android=new UiSelector().descriptionContains("${name}")`, timeout);
        console.log(`Clicked "${name}" report option`);
    }

    // Only Holdings Report shows an "As on <DD/MM/YYYY>" date once expanded - Portfolio Summary
    // and Capital Gain Report don't render a date at all (verified live).
    async getReportAsOnDate(timeout = 5000) {
        await this.findElement('android=new UiSelector().descriptionMatches("^As on \\d{2}/\\d{2}/\\d{4}$")', timeout);
        const nodes = await this.getDescribedElements();
        const node = nodes.find(n => /^As on \d{2}\/\d{2}\/\d{4}$/.test(n.desc.trim()));
        if (!node) return null;
        const m = node.desc.match(/(\d{2})\/(\d{2})\/(\d{4})/);
        return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
    }

    // Portfolio Summary Report's Start/End Date fields render as plain text with an empty
    // content-desc (verified live), so they're read via getTextElements rather than
    // getDescribedElements. Both fields show the identical "03 Sep 2026" format with no other
    // distinguishing label text in the accessibility tree, so Start vs. End is resolved by
    // left-to-right position (Start Date sits to the left of End Date on screen).
    async getPortfolioSummaryDates(timeout = 5000) {
        const dateSelector = 'android=new UiSelector().textMatches("^\\d{1,2} [A-Za-z]{3,9} \\d{4}$")';
        await this.findElement(dateSelector, timeout);
        const nodes = await this.getTextElements();
        const dateNodes = nodes
            .filter(n => /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}$/.test(n.text.trim()))
            .sort((a, b) => a.x1 - b.x1);
        const [startNode, endNode] = dateNodes;
        return {
            startDate: startNode ? parseNfoDate(startNode.text) : null,
            endDate: endNode ? parseNfoDate(endNode.text) : null,
        };
    }

    // Capital Gain Report's "Choose Financial Year" value is likewise plain text with an empty
    // content-desc (e.g. "Apr 2026-Mar 2027").
    async getCapitalGainFinancialYear(timeout = 5000) {
        const fySelector = 'android=new UiSelector().textMatches("^[A-Za-z]{3} \\d{4}-[A-Za-z]{3} \\d{4}$")';
        await this.findElement(fySelector, timeout);
        const nodes = await this.getTextElements();
        const fyNode = nodes.find(n => /^[A-Za-z]{3}\s+\d{4}-[A-Za-z]{3}\s+\d{4}$/.test(n.text.trim()));
        return fyNode ? fyNode.text.trim() : null;
    }

    async clickDownloadButton(timeout = 5000) {
        await this.click(this.downloadButton, timeout);
        console.log('Clicked DOWNLOAD button');
    }

    async clickOrderBookMenu(timeout = 5000) {
        await this.click(this.orderBookMenuButton, timeout);
        console.log('Clicked Order Book menu button');
    }

    async getOrderBookHeader(timeout = 5000) {
        const el = await this.findElement(this.orderBookHeader, timeout);
        return ((await el.getAttribute('content-desc')) || '').trim();
    }

    // The date range reads like "27 Aug 2026 - 03 Sep 2026" - reusing parseNfoDate since it
    // already handles this "DD Mon YYYY" format (its optional ordinal suffix simply doesn't match
    // here, which is fine).
    async getOrderBookDateRange(timeout = 5000) {
        const selector = 'android=new UiSelector().descriptionMatches("^\\d{1,2} [A-Za-z]{3,9} \\d{4} - \\d{1,2} [A-Za-z]{3,9} \\d{4}$")';
        const el = await this.findElement(selector, timeout);
        const desc = ((await el.getAttribute('content-desc')) || '').trim();
        const [startText, endText] = desc.split(' - ');
        return {
            startDate: startText ? parseNfoDate(startText) : null,
            endDate: endText ? parseNfoDate(endText) : null,
        };
    }

    async goBackFromOrderBook() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from Order Book to Accounts tab');
    }

    async clickBankMenu(timeout = 5000) {
        await this.click(this.bankMenuButton, timeout);
        console.log('Clicked Bank menu button');
    }

    async getBanksHeader(timeout = 5000) {
        const el = await this.findElement(this.banksHeader, timeout);
        return ((await el.getAttribute('content-desc')) || '').trim();
    }

    // Bank rows read like "HDFC BANK\nAccount Number ending with 4 1 1 6" - the primary bank's
    // radio indicator is a purely visual fill with no accessibility signal behind it (verified
    // live: both getAttribute('selected') and the WebDriver isSelected() command read false/false
    // for every bank regardless of which one is actually selected on screen), so this only
    // returns the bank names - selection state can't be determined through automation here.
    async getBankList(timeout = 5000) {
        const found = await this.isElementVisible('android=new UiSelector().descriptionContains("Account Number ending with")', timeout);
        if (!found) return [];
        const nodes = await this.getDescribedElements();
        return nodes
            .filter(n => n.desc.includes('Account Number ending with'))
            .map(n => n.desc.split('\n')[0].trim());
    }

    async goBackFromBank() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from Bank to Accounts tab');
    }

    async clickAutopayMenu(timeout = 5000) {
        await this.click(this.autopayMenuButton, timeout);
        console.log('Clicked Auto Pay menu button');
    }

    // Autopay mandates read like "HDFC BANK . Account number ending with 4 1 1 6\nACTIVE\n
    // <mandate id>\nCreated on <date>" - "Created on" is a stable, unique marker for these rows
    // (unlike the Bank screen's "Account Number ending with", these use lowercase "number", and
    // "Created on" doesn't appear anywhere else on this screen).
    async getAutopayList(timeout = 5000) {
        const found = await this.isElementVisible('android=new UiSelector().descriptionContains("Created on")', timeout);
        if (!found) return [];
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => n.desc.includes('Created on')).map(n => n.desc);
    }

    async isAutopayEmptyMessageShown(timeout = 3000) {
        return this.isElementVisible('android=new UiSelector().descriptionContains("You do not have Autopay Active")', timeout);
    }

    async goBackFromAutopay() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from Auto Pay to Accounts tab');
    }

    // Shared by the Home tab and the dedicated Portfolio tab - both render the same merged
    // "Mutual Funds Portfolio Summary." content-desc (verified live: identical text on both).
    async readPortfolioSummary(timeout = 8000) {
        const el = await this.findElement(this.portfolioSummary, timeout);
        const raw = (await el.getAttribute('content-desc')) || '';
        const text = raw.replace(/&#10;/g, '\n').replace(/&amp;/g, '&');
        const summary = parsePortfolioSummary(text);

        console.log('--- Mutual Funds Portfolio Summary ---');
        for (const [field, value] of Object.entries(summary)) {
            console.log(`  ${field}: ${value}`);
        }
        return summary;
    }

    // "2 Active SIPs ₹1500.00, Double tap to view active plans." on the Portfolio tab - read before
    // navigating away, so it can be compared against the Manage SIP list screen's own card count.
    async getActiveSipsCount(timeout = 5000) {
        const el = await this.findElement(this.activeSipsTile, timeout);
        const desc = (await el.getAttribute('content-desc')) || '';
        const m = desc.match(/(\d+)\s+Active SIPs/i);
        return m ? Number(m[1]) : null;
    }

    async clickActiveSipsTile(timeout = 5000) {
        await this.click(this.activeSipsTile, timeout);
        console.log('Clicked "Active SIPs" tile');
    }

    // Each card on the Manage SIP list reads "<Fund Name>\nFrequency\n<due day text>\nSystematic
    // Investment Plan Amount.\n₹<amount>" as one merged content-desc.
    parseSipCard(desc) {
        const lines = desc.split('\n').map(l => l.trim());
        const freqIdx = lines.indexOf('Frequency');
        const amountLabelIdx = lines.findIndex(l => l.startsWith('Systematic Investment Plan Amount'));
        return {
            name: lines[0],
            frequency: freqIdx >= 0 ? lines[freqIdx + 1] : null,
            amount: amountLabelIdx >= 0 ? lines[amountLabelIdx + 1] : null,
        };
    }

    // Returns the Manage SIP list's cards in document (top-to-bottom) order, each carrying its own
    // node bounds - needed by clickManageSipCard since the card body itself isn't clickable.
    async getManageSipCards() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => n.desc.includes('\nFrequency\n')).map(n => ({ ...this.parseSipCard(n.desc), node: n }));
    }

    // A Manage SIP card's own body is not clickable (verified live: Appium click()/tapNode() on its
    // center, and even a raw adb double-tap, all left the screen unchanged) - the real tap target is
    // a hidden, unlabeled (NAF) chevron Button nested inside it, consistently inset 45px from the
    // card's right/bottom edges with a fixed 132px square (measured live from the raw accessibility
    // XML on two differently-sized cards - both matched this offset exactly).
    async clickManageSipCard(cardNode) {
        const x = cardNode.node ? cardNode.node.x2 - 111 : cardNode.x2 - 111;
        const y = cardNode.node ? cardNode.node.y2 - 111 : cardNode.y2 - 111;
        this.adbTap(x, y);
        console.log(`Tapped SIP card chevron: "${(cardNode.name || cardNode.desc || '').split('\n')[0]}"`);
    }

    // The SIP Detail screen renders each field as a separate label node with its value directly
    // below it in the same x-column (findValueBelow), except the fund name (first node, unlabeled)
    // and the SIP ID label, which literally reads "Systematic Investment Plan I D." (note the
    // spaced-out "I D.").
    async readSipDetail(timeout = 8000) {
        await this.findElement('android=new UiSelector().description("Systematic Investment Plan Detail.")', timeout);
        const nodes = await this.getDescribedElements();

        const dueDateLabel = nodes.find(n => n.desc.startsWith('Systematic Investment Plan Due Date'));
        // The fund name is the one unlabeled node immediately above the Due Date label (verified
        // live: no other content sits between them).
        const dueDateIdx = nodes.indexOf(dueDateLabel);
        const name = dueDateIdx > 0 ? nodes[dueDateIdx - 1].desc.trim() : null;
        const amountLabel = nodes.find(n => n.desc.startsWith('Systematic Investment Plan Amount'));
        const mandateBankLabel = nodes.find(n => n.desc.trim() === 'Mandate Bank');
        const mandateIdLabel = nodes.find(n => n.desc.trim() === 'Mandate ID');
        const sipIdLabel = nodes.find(n => n.desc.startsWith('Systematic Investment Plan I D'));

        const detail = {
            name,
            dueDate: dueDateLabel ? this.findValueBelow(nodes, dueDateLabel) : null,
            amount: amountLabel ? this.findValueBelow(nodes, amountLabel) : null,
            sipId: sipIdLabel ? this.findValueBelow(nodes, sipIdLabel) : null,
            mandateBank: mandateBankLabel ? this.findValueBelow(nodes, mandateBankLabel) : null,
            mandateId: mandateIdLabel ? this.findValueBelow(nodes, mandateIdLabel) : null,
        };

        console.log('--- SIP Detail ---');
        for (const [field, value] of Object.entries(detail)) {
            console.log(`  ${field}: ${value}`);
        }
        return detail;
    }

    // Instalment history rows ("<Nth> Instalment", "SUCCESS"/status, "Date: ..., Amount: ₹...")
    // are the last content on the SIP Detail screen, so boundary-scrolling on them reaches bottom.
    async scrollSipDetailToBottom(maxScrolls = 15) {
        await this.scrollToBoundary('android=new UiSelector().descriptionContains("Instalment")', 'down', { maxScrolls });
        console.log('Scrolled to bottom of SIP Detail screen');
    }

    // Two back-presses out of SIP Detail: one pops back to the Manage SIP list, the second pops
    // that to land back on the Portfolio tab (verified live - no intermediate screen either hop).
    async goBackFromSipDetail() {
        await this.driver.back();
        await this.pause(1000);
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from SIP Detail to Portfolio page');
    }

    // Returns the Portfolio page's own fund holding cards (below the Active SIPs tile) in
    // document order - distinct from Manage SIP's cards, which live on a different screen.
    async getPortfolioFundCards() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => n.desc.includes('Invest Amount') && n.desc.includes('Current Value'));
    }

    async clickPortfolioFundCard(cardNode, timeout = 5000) {
        const el = await this.driver.$(`android=new UiSelector().description("${cardNode.desc}")`);
        await el.waitForDisplayed({ timeout });
        await el.click();
        console.log(`Clicked fund card: "${cardNode.desc.split('\n')[0]}"`);
    }

    // Opens as a bottom sheet ("Scrim" is its first node) over the Portfolio page, laid out as a
    // grid of 2-3 label/value columns per row. findValueBelow (label directly above its value in
    // the same x-column) does NOT work here - verified live: middle/right-column values are offset
    // well past the label's own x-tolerance (e.g. "Current Value" label x1=408 vs its own value
    // "₹2639.00" x1=454, a 46px gap that's bigger than the tolerance and lands on the WRONG node,
    // the next row's label at a closer x). Grouping nodes into rows by y1 proximity and pairing a
    // label row with the value row right after it (same column count, matched by x-sorted index)
    // sidesteps the x-offset entirely.
    async readFundHoldingDetail(timeout = 8000) {
        await this.findElement(this.actionsButton, timeout);
        const nodes = await this.getDescribedElements();
        const scrimIdx = nodes.findIndex(n => n.desc === 'Scrim');
        const name = scrimIdx >= 0 && nodes[scrimIdx + 1] ? nodes[scrimIdx + 1].desc.trim() : null;
        const category = scrimIdx >= 0 && nodes[scrimIdx + 2] ? nodes[scrimIdx + 2].desc.trim() : null;

        const startIdx = nodes.findIndex(n => n.desc.trim() === 'Invest Amount');
        const endIdx = nodes.findIndex(n => n.desc.includes('Actions button'));
        const fieldNodes = startIdx >= 0 && endIdx >= 0 ? nodes.slice(startIdx, endIdx) : [];

        const rows = [];
        for (const n of fieldNodes) {
            const row = rows.find(r => Math.abs(r[0].y1 - n.y1) < 15);
            if (row) row.push(n); else rows.push([n]);
        }
        rows.forEach(r => r.sort((a, b) => a.x1 - b.x1));

        const fieldMap = {};
        for (let i = 0; i + 1 < rows.length; i += 2) {
            const [labelRow, valueRow] = [rows[i], rows[i + 1]];
            labelRow.forEach((labelNode, idx) => {
                fieldMap[labelNode.desc.trim()] = valueRow[idx] ? valueRow[idx].desc.trim() : null;
            });
        }

        const detail = {
            name,
            category,
            investAmount: fieldMap['Invest Amount'] || null,
            currentValue: fieldMap['Current Value'] || null,
            returnPercent: fieldMap['Return (%)'] || null,
            xirr: fieldMap['Extended Internal Rate of Return.'] || null,
            dayChange: fieldMap['Day Change'] || null,
            dayChangePercent: fieldMap['Day Change (%)'] || null,
            averageNav: fieldMap['Average Net Asset Value'] || null,
            currentNav: fieldMap['Current Net Asset Value'] || null,
            balanceUnits: fieldMap['Balance Units'] || null,
            folioNumber: fieldMap['Folio Number'] || null,
            dividend: fieldMap['Dividend'] || null,
        };

        console.log('--- Fund Holding Detail ---');
        for (const [field, value] of Object.entries(detail)) {
            console.log(`  ${field}: ${value}`);
        }
        return detail;
    }

    async clickActionsButton(timeout = 5000) {
        await this.click(this.actionsButton, timeout);
        console.log('Clicked "Actions" button');
    }

    async clickRedeemFund(timeout = 5000) {
        await this.click(this.redeemFundOption, timeout);
        console.log('Clicked "Redeem Fund"');
    }

    // "Folio No:" and its value are adjacent in document order on the Redemption screen.
    async readRedeemFolioNumber(timeout = 5000) {
        await this.findElement('android=new UiSelector().description("Redemption")', timeout);
        const nodes = await this.getDescribedElements();
        const idx = nodes.findIndex(n => n.desc.trim() === 'Folio No:');
        return idx >= 0 && nodes[idx + 1] ? nodes[idx + 1].desc.trim() : null;
    }

    async clickRedeemAll(timeout = 5000) {
        await this.click('android=new UiSelector().description("Redeem All")', timeout);
        console.log('Clicked "Redeem All"');
    }

    async clickSwitchFund(timeout = 5000) {
        await this.click(this.switchFundOption, timeout);
        console.log('Clicked "Switch Fund"');
    }

    async clickTransactionDetails(timeout = 5000) {
        await this.click(this.transactionDetailsOption, timeout);
        console.log('Clicked "Transaction Details"');
    }

    async clickFundOverview(timeout = 5000) {
        await this.click(this.fundOverviewOption, timeout);
        console.log('Clicked "Fund Overview"');
    }

    // Each of Redeem Fund/Switch Fund/Transaction Details/Fund Overview is opened from, and a
    // single back-press returns straight to, the same Actions menu sheet - verified live for all
    // four (Fund Overview is a full screen with its own "Back" button, unlike the other three
    // which use "Close", but a hardware back-press behaves identically for all of them).
    async goBackToActionsMenu() {
        await this.driver.back();
        await this.pause(1200);
        console.log('Navigated back to Actions menu');
    }

    // Two back-presses out of the Actions menu: one closes it back to the holding detail sheet,
    // the second closes that sheet back to the Portfolio page (verified live - no other screen in
    // between either hop).
    async goBackFromActionsMenuToPortfolio() {
        await this.driver.back();
        await this.pause(1000);
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from Actions menu to Portfolio page');
    }

    // The Handpick Collections tile reads "High Returns\n12\nFunds" - read before navigating away,
    // so it can be compared against the list screen's own count after the tap.
    async getHighReturnsTileCount(timeout = 5000) {
        return this.getCollectionTileCount('High Returns', timeout);
    }

    // The list screen's own header is a standalone "<N> Funds" element (distinct from any fund
    // card's "Fund of Funds" category text, which also happens to contain the word "Funds").
    async getHighReturnsListCount(timeout = 5000) {
        return this.getCollectionListCount(timeout);
    }

    async clickHighReturnsCollection(timeout = 5000) {
        return this.clickCollection('High Returns', timeout);
    }

    // Generic versions of the three methods above, for the other Handpick Collections tiles
    // ("Debt", "Tax Saving", "Large Cap", "Mid Cap", "Small Cap") which follow the same
    // "<Name>\n<N>\nFunds" tile format and "<N> Funds" list header.
    async getCollectionTileCount(name, timeout = 5000) {
        const el = await this.findElement(`android=new UiSelector().descriptionContains("${name}")`, timeout);
        const desc = (await el.getAttribute('content-desc')) || '';
        const m = desc.match(/(\d+)\s+Funds/i);
        return m ? Number(m[1]) : null;
    }

    async getCollectionListCount(timeout = 5000) {
        await this.findElement(this.fundCard, timeout);
        const nodes = await this.getDescribedElements();
        const headerNode = nodes.find(n => /^\d+\s+Funds$/i.test(n.desc.trim()));
        return headerNode ? Number(headerNode.desc.match(/\d+/)[0]) : null;
    }

    async clickCollection(name, timeout = 5000) {
        await this.click(`android=new UiSelector().descriptionContains("${name}")`, timeout);
        console.log(`Clicked "${name}" under Handpick Collections`);
    }

    // "Trending Funds" is the last section on the Home tab, so reaching it is the same as
    // reaching the bottom - but scrollToSection stops the moment its label+button appear rather
    // than waiting for the fund list below to finish loading/paginating, which is both correct and
    // far faster than a boundary-scroll (verified live: boundary-scrolling the whole fund-card set
    // took ~58s; boundary-scrolling the whole screen's every element took ~180s - both dominated by
    // swipes spent waiting on content this method doesn't actually need yet).
    async scrollHomeToBottom(maxScrolls = 20) {
        await this.scrollToSection('Trending Funds', maxScrolls);
        console.log('Scrolled to bottom of Mutual Funds Home tab');
    }

    // Boundary-aware, like ResearchCalls' scrollUp/countSymbols - swipes until the visible set of
    // fund cards stops changing in each direction, rather than a fixed swipe count.
    async scrollListToBottomThenTop(maxScrolls = 20) {
        await this.scrollToBoundary(this.fundCard, 'down', { maxScrolls });
        console.log('Scrolled to bottom of fund list');
        await this.scrollToBoundary(this.fundCard, 'up', { maxScrolls });
        console.log('Scrolled back to top of fund list');
    }

    async clickFirstFund(timeout = 5000) {
        const el = await this.findElement(this.fundCard, timeout);
        const desc = (await el.getAttribute('content-desc')) || '';
        const name = desc.split('.')[0].trim();
        await el.click();
        console.log(`Clicked first fund: "${name}"`);
        return name;
    }

    // The period comes from the list's year selector pill ("1Y Returns" / "3Y Returns" / ...), and
    // the % from the first fund card ("<Name>. Categories: .... 1 Year Return value: 60.95%.,
    // Double tap to view details."). The card names its own period too - cross-checked against the
    // pill so a list that hasn't refreshed after a period change isn't compared against the wrong
    // Annualised period. Must be called with the list at the top, so the first card found is the
    // one clickFirstFund() then opens.
    // Screens without that pill (Home's Trending Funds, Explore's category lists - their period is
    // set through a section picker instead) fall back to the period the card itself names.
    async getFirstFundListReturn(timeout = 5000) {
        const pill = await this.getListReturnPeriod(1500).catch(() => null);
        const pillYears = pill && /^(\d+)Y/.test(pill) ? Number(pill.match(/^(\d+)Y/)[1]) : null;

        const el = await this.findElement(this.fundCard, timeout);
        const desc = (await el.getAttribute('content-desc')) || '';
        const name = desc.split('.')[0].trim();
        const m = desc.match(/(\d+)\s+Years?\s+Return value:\s*(NA|-?[\d.]+%)/i);
        const cardYears = m ? Number(m[1]) : null;
        console.log(`Fund list year selector: ${pill || `(no "nY Returns" selector on this screen - using the card's ${cardYears ?? '?'}Y period)`}`);
        const info = { name, years: pillYears ?? cardYears, value: m ? m[2] : null };
        console.log(`First fund in list: "${name}" - ${cardYears ?? '?'}Y return: ${info.value ?? '(not found)'}`);
        if (pillYears !== null && cardYears !== null && pillYears !== cardYears) {
            console.error(`FAIL: year selector shows ${pillYears}Y but the fund card shows a ${cardYears}Y return`);
            info.years = null;
        }
        return info;
    }

    // The whole check for any step that opens a fund from a list: read the first fund's list %,
    // open it, and verify Annualised for the same period. Leaves the app on the fund detail screen
    // (with Annualised back on its default period), exactly where clickFirstFund() alone would.
    async openFirstFundAndVerifyReturn() {
        const listReturn = await this.getFirstFundListReturn();
        const name = await this.clickFirstFund();
        await this.pause(1500);
        await this.verifyAnnualisedMatchesListReturn(listReturn);
        return name;
    }

    // Compares the list card's return % against the fund detail's "Annualised" value for the SAME
    // period (the Annualised box has its own 1Y/3Y/5Y picker). The detail screen always opens on
    // the first period option, which later steps (cycleAnnualisedReturnPeriods) rely on - so if a
    // different period had to be selected here, the first one is re-selected before returning.
    async verifyAnnualisedMatchesListReturn(listInfo) {
        if (!listInfo || listInfo.years === null || listInfo.value === null) {
            console.error('FAIL: could not read the year selector or the return % from the fund list - nothing to compare');
            return false;
        }
        const period = `${listInfo.years}Y`;
        await this.openAnnualisedReturnPeriodPicker();
        const options = await this.getAnnualisedReturnPeriodOptions();
        if (!options.includes(period)) {
            await this.dismissReturnPeriodPicker();
            console.error(`FAIL: Annualised box has no "${period}" option (options: ${options.join(', ') || 'none'})`);
            return false;
        }
        if (period === options[0]) {
            await this.dismissReturnPeriodPicker();
        } else {
            await this.selectAnnualisedReturnPeriod(period);
            await this.pause(800);
        }

        const { annualised } = await this.readFundNavAndAnnualised();
        const toNum = s => (s && /\d/.test(s) ? parseFloat(s.replace('%', '')) : null);
        const listNum = toNum(listInfo.value);
        const detailNum = toNum(annualised);
        const match = listNum !== null && detailNum !== null ? listNum === detailNum : listInfo.value === annualised;
        const result = `${period} return for "${listInfo.name}" - fund list: ${listInfo.value}, Annualised (${period}): ${annualised}`;
        // console.error marks the whole run FAIL in the HTML report, not just this TC in the summary.
        if (match) console.log(`${result} - PASS (match)`);
        else console.error(`${result} - FAIL (mismatch)`);

        if (period !== options[0]) {
            await this.openAnnualisedReturnPeriodPicker();
            await this.selectAnnualisedReturnPeriod(options[0]);
            await this.pause(800);
        }
        return match;
    }

    // NAV and Annualised sit as label-above-value pairs (findValueBelow), not side-by-side like
    // most of the app's other detail screens - "NAV as on <date>" carries the date inline with the
    // label rather than as its own element.
    async readFundNavAndAnnualised(timeout = 8000) {
        await this.findElement('android=new UiSelector().descriptionContains("NAV as on")', timeout);
        const nodes = await this.getDescribedElements();

        const navLabelNode = nodes.find(n => n.desc.startsWith('NAV as on'));
        const annualisedLabelNode = nodes.find(n => n.desc.trim() === 'Annualised');

        const dateMatch = navLabelNode ? navLabelNode.desc.match(/NAV as on\s+(.+)/) : null;
        const asOnDate = dateMatch ? dateMatch[1].trim() : null;
        const nav = navLabelNode ? this.findValueBelow(nodes, navLabelNode) : null;
        const annualised = annualisedLabelNode ? this.findValueBelow(nodes, annualisedLabelNode) : null;

        console.log(`NAV: ${nav} (as on ${asOnDate})`);
        console.log(`Annualised: ${annualised} (as on ${asOnDate})`);

        // NAV is only ever published for a trading day that has already closed, so the latest
        // available NAV date can never be later than today - it can lag behind (weekends,
        // holidays), but never lead.
        const navDate = asOnDate ? parseNavDate(asOnDate) : null;
        let isLatestOrToday = null;
        if (navDate) {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            isLatestOrToday = navDate.getTime() <= today.getTime();
            console.log(`NAV date check: "${asOnDate}" - ${isLatestOrToday ? 'PASS (on or before today)' : 'FAIL (in the future)'}`);
        }

        return { nav, asOnDate, annualised, isLatestOrToday };
    }

    // "Min. Invest Amt" / "Total Assets" / "Exit Load" sit in one label row with their values in
    // one row below - but unlike NAV/Annualised, the columns aren't consistently left-aligned
    // (Exit Load's value is right-aligned under a wider label), so findValueBelow's x-tolerance
    // match doesn't line up. Instead, both rows are sorted left-to-right and zipped by position,
    // which holds regardless of each column's own text alignment.
    async readFundAdditionalInfo(timeout = 5000) {
        const labelTexts = ['Min. Invest Amt', 'Total Assets', 'Exit Load'];
        await this.findElement(`android=new UiSelector().description("${labelTexts[0]}")`, timeout);
        const nodes = await this.getDescribedElements();

        const labelNodes = labelTexts
            .map(text => nodes.find(n => n.desc.trim() === text))
            .filter(Boolean)
            .sort((a, b) => a.x1 - b.x1);

        const rowTop = Math.min(...labelNodes.map(n => n.y2));
        const valueNodes = nodes
            .filter(n => !labelNodes.includes(n) && n.y1 >= rowTop && n.y1 <= rowTop + 120)
            .sort((a, b) => a.x1 - b.x1);

        const result = {};
        labelNodes.forEach((labelNode, i) => {
            result[labelNode.desc.trim()] = valueNodes[i] ? valueNodes[i].desc.trim() : null;
        });

        console.log('--- Additional Fund Info ---');
        for (const [field, value] of Object.entries(result)) {
            console.log(`  ${field}: ${value}`);
        }
        return result;
    }

    // The fund detail chart's period tabs read like "threeMonths chart period.\nTab 1 of 7" - a
    // newline, not a space, separates "chart period." from "Tab N of M" (verified live). Only the
    // tab position and the "of <N>" total are guaranteed to stay stable across periods (the
    // period name itself, e.g. "threeMonths", isn't known in advance for every tab), so these are
    // matched by position rather than by name.
    async getChartPeriodTabCount(timeout = 5000) {
        await this.findElement('android=new UiSelector().descriptionMatches(".+ chart period\\.\\s*Tab \\d+ of \\d+$")', timeout);
        const nodes = await this.getDescribedElements();
        const tabNode = nodes.find(n => /chart period\.\s*Tab \d+ of \d+$/.test(n.desc.trim()));
        if (!tabNode) return 0;
        const m = tabNode.desc.match(/Tab \d+ of (\d+)$/);
        return m ? Number(m[1]) : 0;
    }

    async clickChartPeriodTab(tabNumber, timeout = 5000) {
        const selector = `android=new UiSelector().descriptionMatches(".+ chart period\\.\\s*Tab ${tabNumber} of \\d+$")`;
        const el = await this.findElement(selector, timeout);
        const desc = (await el.getAttribute('content-desc')) || '';
        const periodName = desc.split(' chart period.')[0].trim();
        await el.click();
        console.log(`Clicked chart period tab ${tabNumber}: "${periodName}"`);
        return periodName;
    }

    // Cycles every chart period tab in order (1 -> "of <N>"), ending on whichever tab is last -
    // conventionally "max" on this screen's chart.
    async cycleChartPeriods() {
        const total = await this.getChartPeriodTabCount();
        if (!total) {
            console.log('Chart period tabs not found - skipping');
            return [];
        }
        console.log(`Chart period tabs found: ${total}`);

        const results = [];
        for (let i = 1; i <= total; i++) {
            const periodName = await this.clickChartPeriodTab(i);
            await this.pause(800);
            results.push({ tab: i, period: periodName });
        }
        return results;
    }

    async openAnnualisedReturnPeriodPicker(timeout = 5000) {
        await this.click(this.annualisedReturnPeriodButton, timeout);
        console.log('Opened return period picker (Annualised box)');
    }

    // Picker options are short chips ("1Y", "3Y", "5Y", ...) alongside a "Scrim" backdrop element
    // used only to dismiss the picker - excluded here since it isn't a selectable period.
    async getAnnualisedReturnPeriodOptions() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => /^\d+[A-Za-z]+$/.test(n.desc.trim())).map(n => n.desc.trim());
    }

    async selectAnnualisedReturnPeriod(label, timeout = 3000) {
        await this.click(`android=new UiSelector().description("${label}")`, timeout);
        console.log(`Selected return period: ${label}`);
    }

    // Tapping the backdrop closes any of this screen's return-period pickers without choosing
    // anything - used to back out once the already-selected default period has been read, since
    // re-selecting it is unnecessary. Shared by the Annualised box and the section pickers below.
    async dismissReturnPeriodPicker(timeout = 3000) {
        await this.click('android=new UiSelector().description("Scrim")', timeout);
        console.log('Dismissed return period picker without selecting');
    }

    // Selecting a period only changes what's under "Annualised" (NA when the fund doesn't have
    // enough history for that period yet) - NAV itself never depends on the selected period.
    //
    // The picker exposes no "selected" attribute on its options (verified against the raw page
    // source - every chip reports selected="false"), so there's no accessibility signal for which
    // one is already active. The app always pre-selects the first/shortest period in the list
    // (e.g. "1Y") whenever the fund detail screen first loads - so that value is read directly off
    // the screen before ever opening the picker, and only the remaining options get clicked.
    async cycleAnnualisedReturnPeriods() {
        const defaultInfo = await this.readFundNavAndAnnualised();

        await this.openAnnualisedReturnPeriodPicker();
        const options = await this.getAnnualisedReturnPeriodOptions();
        console.log(`Available return period options: ${options.join(', ') || '(none found)'}`);
        if (!options.length) {
            await this.dismissReturnPeriodPicker();
            return [];
        }

        const [defaultPeriod, ...otherPeriods] = options;
        console.log(`--- Return period: ${defaultPeriod} (already selected by default - not re-clicking) ---`);
        await this.dismissReturnPeriodPicker();
        const results = [{ period: defaultPeriod, ...defaultInfo }];

        for (const option of otherPeriods) {
            const pickerOpen = await this.isElementVisible(`android=new UiSelector().description("${option}")`, 1000);
            if (!pickerOpen) {
                await this.openAnnualisedReturnPeriodPicker();
            }
            await this.selectAnnualisedReturnPeriod(option);
            await this.pause(800);

            console.log(`--- Return period: ${option} ---`);
            const info = await this.readFundNavAndAnnualised();
            results.push({ period: option, ...info });
        }
        return results;
    }

    // "Peer Comparison" and "Funds in this Category" are two separate instances of the exact same
    // widget (section label, "Return period button. Currently showing <period> values..." button,
    // a short fund list, a "View More" that expands it once then disappears) - handled generically
    // by section label rather than duplicating this per section.
    // Stops once the section's return-period button is found, not just its label - this screen
    // mounts a section's children progressively as it scrolls into view, so the label alone can be
    // present (barely on-screen) while the button/list beneath it aren't rendered yet.
    //
    // The button/label surfacing is only the top edge of the section - its fund list and trailing
    // "View More" sit further down and are confirmed (via a live bounds check) to still be
    // unmounted at that exact scroll position, just past the bottom of the screen. One more swipe
    // brings them into view - safe because the label was only just entering the viewport, so it
    // still has most of the screen's height of room to move up without scrolling off the top.
    async scrollToSection(labelText, maxScrolls = 15) {
        for (let i = 0; i < maxScrolls; i++) {
            if (await this.getSectionReturnPeriodInfo(labelText)) {
                await this.swipe('down');
                await this.pause(400);
                console.log(`Scrolled to "${labelText}" section`);
                return true;
            }
            await this.swipe('down');
            await this.pause(400);
        }
        const found = !!(await this.getSectionReturnPeriodInfo(labelText));
        if (!found) console.log(`"${labelText}" section not found after ${maxScrolls} scrolls`);
        return found;
    }

    // "View More" expands the list in place and disappears once the whole list is showing, rather
    // than paginating repeatedly - so this only ever needs to click it once, if it's there at all.
    async clickSectionViewMoreIfPresent(labelText) {
        const nodes = await this.getDescribedElements();
        const labelNode = nodes.find(n => n.desc.trim() === labelText);
        if (!labelNode) {
            console.log(`"${labelText}" section not found - skipping View More`);
            return false;
        }
        const viewMoreNode = nodes
            .filter(n => n.desc.trim() === 'View More' && n.y1 > labelNode.y1)
            .sort((a, b) => a.y1 - b.y1)[0];
        if (!viewMoreNode) {
            console.log(`No "View More" to click under "${labelText}"`);
            return false;
        }
        await this.tapNode(viewMoreNode);
        console.log(`Clicked "View More" under "${labelText}"`);
        await this.pause(1000);
        return true;
    }

    // Unlike the Annualised box, this button's own text names the currently active period
    // ("Currently showing 3 Years Return values...") - read directly instead of guessing a
    // default, and the node itself is what openSectionReturnPeriodPicker taps (via tapNode, since
    // both sections can render this exact same text when they default to the same period, which a
    // plain description() selector can't tell apart).
    //
    // The button sits in the SAME row as the section label (title on the left, button on the
    // right) rather than below it - its y1 can even be a few px less than the label's own due to
    // baseline/padding differences, so "nearest by row" is matched on absolute y distance rather
    // than requiring y1 to be strictly greater.
    async getSectionReturnPeriodInfo(labelText) {
        const nodes = await this.getDescribedElements();
        const labelNode = nodes.find(n => n.desc.trim() === labelText);
        if (!labelNode) return null;
        const buttonNode = nodes
            .filter(n => n.desc.includes('Currently showing'))
            .sort((a, b) => Math.abs(a.y1 - labelNode.y1) - Math.abs(b.y1 - labelNode.y1))[0];
        if (!buttonNode) return null;
        const m = buttonNode.desc.match(/Currently showing (.+?) values/);
        return { node: buttonNode, currentPeriod: m ? m[1].trim() : null };
    }

    async openSectionReturnPeriodPicker(labelText) {
        const info = await this.getSectionReturnPeriodInfo(labelText);
        if (!info) throw new Error(`Return period button not found for "${labelText}"`);
        await this.tapNode(info.node);
        console.log(`Opened return period picker for "${labelText}"`);
    }

    // Options here read as full phrases ("1 Year Return", "3 Years Return", ...), unlike the
    // Annualised box's short "1Y"/"3Y"/"5Y" chips.
    async getSectionReturnPeriodOptions() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => /^\d+\s+Years?\s+Return$/i.test(n.desc.trim())).map(n => n.desc.trim());
    }

    async selectSectionReturnPeriod(label, timeout = 3000) {
        await this.click(`android=new UiSelector().description("${label}")`, timeout);
        console.log(`Selected return period: ${label}`);
    }

    // Scrolls to the section, expands its list via View More (if present), then cycles every
    // return-period option that isn't already selected - skipping the current one without
    // clicking it, exactly as cycleAnnualisedReturnPeriods does for the box above.
    //
    // scrollToBottom: "Funds in this Category" paginates - tapping View More once only loads a few
    // more rows and reveals a second View More further down, unlike Peer Comparison's short list
    // which reveals everything in one tap. When set, an extra generic scroll-to-bottom pass runs
    // after the tap, settling the list before the return-period button is touched (the button
    // itself stays reachable throughout - verified live, it isn't scrolled off-screen by this).
    async cycleSectionReturnPeriods(labelText, { scrollToBottom = false } = {}) {
        const scrolled = await this.scrollToSection(labelText);
        if (!scrolled) return [];

        const viewMoreClicked = await this.clickSectionViewMoreIfPresent(labelText);
        if (viewMoreClicked && scrollToBottom) {
            console.log(`Scrolling to bottom after expanding "${labelText}" list...`);
            await this.scrollToBoundary('android=new UiSelector().descriptionMatches(".+")', 'down', { maxScrolls: 15 });
        }

        const before = await this.getSectionReturnPeriodInfo(labelText);
        if (!before) {
            console.log(`"${labelText}" - return period button not found - skipping`);
            return [];
        }
        console.log(`"${labelText}" - currently showing: ${before.currentPeriod}`);

        await this.openSectionReturnPeriodPicker(labelText);
        const options = await this.getSectionReturnPeriodOptions();
        console.log(`"${labelText}" - available return period options: ${options.join(', ') || '(none found)'}`);

        let pickerOpen = options.length > 0;
        const results = [];
        for (const option of options) {
            if (option === before.currentPeriod) {
                console.log(`"${labelText}" - "${option}" already selected by default - not re-clicking`);
                if (pickerOpen) {
                    await this.dismissReturnPeriodPicker();
                    pickerOpen = false;
                }
                results.push({ period: option, skipped: true });
                continue;
            }

            if (!pickerOpen) {
                await this.openSectionReturnPeriodPicker(labelText);
            }
            await this.selectSectionReturnPeriod(option);
            pickerOpen = false;
            await this.pause(1000);

            const after = await this.getSectionReturnPeriodInfo(labelText);
            console.log(`"${labelText}" - selected "${option}", button now reads: "${after ? after.currentPeriod : null}"`);
            results.push({ period: option, currentPeriod: after ? after.currentPeriod : null });
        }
        return results;
    }

    // For a section like Home's "Trending Funds", where only a single specific period switch is
    // wanted (not a full cycle through every option) - opens the picker and selects `newPeriod`
    // directly, skipping the click entirely if it's already the one showing.
    async changeSectionReturnPeriod(labelText, newPeriod) {
        const before = await this.getSectionReturnPeriodInfo(labelText);
        console.log(`"${labelText}" - currently showing: ${before ? before.currentPeriod : null}`);
        if (before && before.currentPeriod === newPeriod) {
            console.log(`"${labelText}" - "${newPeriod}" already selected - not re-clicking`);
            return before;
        }

        await this.openSectionReturnPeriodPicker(labelText);
        await this.selectSectionReturnPeriod(newPeriod);
        await this.pause(1000);

        const after = await this.getSectionReturnPeriodInfo(labelText);
        console.log(`"${labelText}" - changed to: ${after ? after.currentPeriod : null}`);
        return after;
    }

    // A collection list screen (e.g. High Returns) carries its own return-period filter pill
    // above the fund list - unlike the Annualised box or the section widgets above, its
    // content-desc is just the short label itself ("1Y Returns", "3Y Returns", ...), with no
    // "Return period button..." wrapper text. Its dropdown, however, lists the same long-form
    // options ("1 Year Return", "3 Years Return", ...) the section picker methods already know
    // how to read and select, so this reuses getSectionReturnPeriodOptions/selectSectionReturnPeriod.
    async getListReturnPeriod(timeout = 5000) {
        const el = await this.findElement('android=new UiSelector().descriptionMatches("^\\d+Y Returns$")', timeout);
        return ((await el.getAttribute('content-desc')) || '').trim();
    }

    async openListReturnPeriodPicker(timeout = 5000) {
        await this.click('android=new UiSelector().descriptionMatches("^\\d+Y Returns$")', timeout);
        console.log('Opened return period picker (fund list)');
    }

    // Cycles every option in the list's return-period picker (skipping whichever one is already
    // selected by default), the same way cycleSectionReturnPeriods does for the section widgets -
    // matched by leading digit ("1Y Returns" vs. "1 Year Return") since the pill and its dropdown
    // options use different label formats for the same period.
    // `afterSelect(option)` runs once each newly selected period is showing (not for the default,
    // which was never re-clicked) - e.g. to verify the list against a fund's detail screen for that
    // period. It must leave the app back on this list, picker closed.
    async cycleListReturnPeriods({ afterSelect } = {}) {
        const before = await this.getListReturnPeriod();
        console.log(`List return period - currently showing: ${before}`);
        const beforeNum = (before.match(/\d+/) || [])[0];

        await this.openListReturnPeriodPicker();
        const options = await this.getSectionReturnPeriodOptions();
        console.log(`List return period - available options: ${options.join(', ') || '(none found)'}`);

        let pickerOpen = options.length > 0;
        const results = [];
        for (const option of options) {
            const optionNum = (option.match(/\d+/) || [])[0];
            if (optionNum === beforeNum) {
                console.log(`List return period - "${option}" already selected by default - not re-clicking`);
                if (pickerOpen) {
                    await this.dismissReturnPeriodPicker();
                    pickerOpen = false;
                }
                results.push({ period: option, skipped: true });
                continue;
            }

            if (!pickerOpen) {
                await this.openListReturnPeriodPicker();
            }
            await this.selectSectionReturnPeriod(option);
            pickerOpen = false;
            await this.pause(1000);

            const after = await this.getListReturnPeriod();
            console.log(`List return period - selected "${option}", pill now reads: "${after}"`);
            results.push({ period: option, currentPeriod: after });
            if (afterSelect) await afterSelect(option);
        }
        return results;
    }

    // Category tabs ("Equity", "Debt", "Hybrid" under Trending Funds) are short, exact-text
    // elements - distinct from the Handpick Collections tile that happens to share the same word
    // (e.g. "Debt\nTab...\n23\nFunds" vs. the plain "Debt" tab here), so an exact description()
    // match is safe without needing position-based disambiguation.
    async clickTrendingFundsCategory(category, timeout = 5000) {
        await this.click(`android=new UiSelector().description("${category}")`, timeout);
        console.log(`Clicked "${category}" category under Trending Funds`);
    }

    // Backs out of however many screens deep the fund detail flow went (collection list -> fund
    // detail, or search -> fund detail) until the Home tab's Handpick Collections section is
    // visible again - no fixed press count, since the depth varies by how we got here.
    async navigateBackToHome(maxBackPresses = 5) {
        for (let i = 0; i < maxBackPresses; i++) {
            if (await this.isElementVisible(this.handpickCollectionsLabel, 500)) {
                console.log('Reached Mutual Funds Home screen');
                return true;
            }
            await this.driver.back();
            await this.pause(800);
        }
        const reached = await this.isElementVisible(this.handpickCollectionsLabel, 500);
        if (!reached) console.log(`Could not reach Mutual Funds Home after ${maxBackPresses} back presses`);
        return reached;
    }

    async clickSearchIcon(timeout = 5000) {
        await this.click(this.searchButton, timeout);
        console.log('Opened Mutual Funds search');
    }

    async searchMutualFunds(query, timeout = 5000) {
        const el = await this.findElement(this.searchInput, timeout);
        await el.click();
        await el.setValue(query);
        console.log(`Searched for "${query}"`);
        await this.pause(1000);
    }

    // Result cards share the same content-desc shape as any other fund list on this screen
    // ("<Name>. Categories: ..., Double tap to view details.") - the fund name is everything
    // before the first period.
    async getSearchResultNames() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => n.desc.includes('Double tap to view details')).map(n => n.desc.split('.')[0].trim());
    }

    async verifySearchResults(query) {
        const names = await this.getSearchResultNames();
        const matching = names.filter(n => n.toLowerCase().includes(query.toLowerCase()));
        const allMatch = names.length > 0 && matching.length === names.length;

        console.log(`Search results for "${query}" (${names.length} found):`);
        names.forEach(n => console.log(`  - ${n}`));
        console.log(names.length === 0
            ? `FAIL - no results found for "${query}"`
            : (allMatch ? `PASS - all results contain "${query}"` : `FAIL - ${names.length - matching.length} result(s) do not contain "${query}"`));

        return { names, allMatch };
    }

    // The "Invest in New Fund Offering" banner sits just below the Handpick Collections tiles - one
    // scroll down on Home brings it fully on-screen before tapping it.
    async clickNfoBanner(timeout = 5000) {
        await this.swipe('down');
        await this.pause(500);
        await this.click(this.nfoBanner, timeout);
        console.log('Opened "Invest in New Fund Offering" list');
    }

    // NFO cards are unusually tall, text-heavy paragraphs that (like Peer Comparison's contents
    // earlier) can still be settling into the accessibility tree right as scrollToBoundary reads
    // its "stable" signature - occasionally reporting the boundary one card early. An explicit
    // confirmation swipe catches that: if it reveals anything new, scrolling resumes.
    async scrollNfoListToBottom(maxScrolls = 20) {
        await this.scrollToBoundary(this.nfoCard, 'down', { maxScrolls });

        const cardNames = async () => (await this.getDescribedElements())
            .filter(n => n.desc.includes('Open Date')).map(n => n.desc).join('|');
        const before = await cardNames();
        await this.swipe('down');
        await this.pause(600);
        const after = await cardNames();

        if (after !== before) {
            console.log('Confirmation swipe revealed more NFO cards - continuing to scroll...');
            await this.scrollToBoundary(this.nfoCard, 'down', { maxScrolls });
        }
        console.log('Scrolled to bottom of NFO list');
    }

    // The last fund is whichever NFO card sits lowest on screen once scrolled to the bottom -
    // taps it via tapNode (bounds-based) since its content-desc is a long free-form paragraph, not
    // a stable string a plain description() selector could safely target.
    async clickLastNfoFund() {
        const nodes = await this.getDescribedElements();
        const cards = nodes.filter(n => n.desc.includes('Open Date')).sort((a, b) => b.y1 - a.y1);
        if (!cards.length) throw new Error('No NFO fund cards found');
        const lastCard = cards[0];
        const name = lastCard.desc.split('\n')[0].trim();
        await this.tapNode(lastCard);
        console.log(`Clicked last NFO fund: "${name}"`);
        await this.pause(1500);
        return name;
    }

    // Open Date / Close Date / Allotment Date form the same label-row-then-value-row layout as
    // Min. Invest Amt / Total Assets / Exit Load on a regular fund's detail screen - sorted and
    // zipped by x-position rather than matched by x-tolerance, for the same alignment reasons.
    async readNfoDates(timeout = 8000) {
        await this.findElement('android=new UiSelector().description("Open Date")', timeout);
        const nodes = await this.getDescribedElements();

        const labelTexts = ['Open Date', 'Close Date', 'Allotment Date'];
        const labelNodes = labelTexts
            .map(text => nodes.find(n => n.desc.trim() === text))
            .filter(Boolean)
            .sort((a, b) => a.x1 - b.x1);

        // Window is tighter here than readFundAdditionalInfo's - the very next label
        // ("Minimum Investment Amount") sits only ~95px below this row, and a wider window (that
        // worked fine elsewhere, where the next content is further away) swept it in as if it
        // were a 4th date value, shifting the whole zip by one position.
        const rowTop = Math.min(...labelNodes.map(n => n.y2));
        const valueNodes = nodes
            .filter(n => !labelNodes.includes(n) && n.y1 >= rowTop && n.y1 <= rowTop + 70)
            .sort((a, b) => a.x1 - b.x1);

        const dates = {};
        labelNodes.forEach((labelNode, i) => {
            dates[labelNode.desc.trim()] = valueNodes[i] ? valueNodes[i].desc.trim() : null;
        });

        console.log('--- NFO Dates ---');
        for (const [field, value] of Object.entries(dates)) {
            console.log(`  ${field}: ${value}`);
        }
        return dates;
    }

    // Cross-checks the "NFO will close in N days" banner against the Close Date itself, referring
    // to Open/Close/Allotment together in the log the way the instruction asks.
    async verifyNfoRemainingTime(dates) {
        const remainingNode = (await this.getDescribedElements()).find(n => /NFO will close/i.test(n.desc));
        const remainingText = remainingNode ? remainingNode.desc.trim() : null;
        const statedDays = remainingText ? parseRemainingDaysText(remainingText) : null;

        const closeDate = dates['Close Date'] ? parseNfoDate(dates['Close Date']) : null;
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const actualDays = closeDate ? daysBetween(today, closeDate) : null;

        const matches = statedDays !== null && actualDays !== null && statedDays === actualDays;
        console.log(`Remaining time check - Open: ${dates['Open Date']}, Close: ${dates['Close Date']}, Allotment: ${dates['Allotment Date']}`);
        console.log(`  Banner: "${remainingText}" (${statedDays} day(s) stated) vs computed ${actualDays} day(s) until Close Date - ${matches ? 'PASS (match)' : 'FAIL (mismatch)'}`);
        return { remainingText, statedDays, actualDays, matches };
    }

    // Single label-above-value pair, same shape as NAV/Annualised on a regular fund's detail
    // screen.
    async readNfoMinInvestAmount(timeout = 5000) {
        const nodes = await this.getDescribedElements();
        const labelNode = nodes.find(n => n.desc.trim() === 'Minimum Investment Amount');
        const value = labelNode ? this.findValueBelow(nodes, labelNode) : null;
        console.log(`Minimum Investment Amount: ${value}`);
        return value;
    }

    // Generic scroll-to-bottom-then-top for a whole screen (not a specific list) - reused from the
    // same descriptionMatches(".+") technique as cycleSectionReturnPeriods's scrollToBottom.
    async scrollScreenToBottomThenTop(maxScrolls = 20) {
        await this.scrollToBoundary('android=new UiSelector().descriptionMatches(".+")', 'down', { maxScrolls });
        console.log('Scrolled to bottom of fund detail screen');
        await this.scrollToBoundary('android=new UiSelector().descriptionMatches(".+")', 'up', { maxScrolls });
        console.log('Scrolled back to top of fund detail screen');
    }

    async clickOneTimeButton(timeout = 5000) {
        await this.click(this.oneTimeButton, timeout);
        console.log('Opened One Time order pad');
    }

    // Some schemes (e.g. index/ETF NFOs) genuinely don't support SIP mode and render the button
    // unusable - but the raw accessibility tree's clickable="false" on this exact node turned out
    // to be an unreliable signal for that (verified live: it read false for a fund whose SIP pad
    // opened and worked fine moments later) - clickable only means "this view has its own tap
    // listener", not "this control is enabled", and can be false while a parent view still handles
    // the tap. So this attempts the real click - using BasePage.click()'s own isDisplayed()+
    // isEnabled() wait, the same real enabled-state WebDriver query a live tap would depend on -
    // and only treats it as "not applicable" if that genuinely times out.
    async clickStartSipButtonIfApplicable(timeout = 4000) {
        try {
            await this.click(this.startSipButton, timeout);
            // The tap itself always "succeeds" (the button reports enabled even when the fund has
            // no SIP), so confirm the SIP order pad really opened - its amount field is the signal
            // (same wait as getOrderPadAmount, since the pad's Auto Pay section loads slowly).
            // If it never shows up, throw so the catch below treats SIP as not applicable.
            await this.findElement(this.amountInput, 9000);
            console.log('Opened Systematic Investment Plan order pad');
            return true;
        } catch (err) {
            console.log('Start SIP is not applicable for this fund (order pad did not open) - skipping');
            // Normally still on the fund detail screen (the tap did nothing) - only press Back if
            // something else opened over it, otherwise Back would leave the fund page.
            const stillOnDetail = await this.findElement('android=new UiSelector().descriptionContains("NAV as on")', 2000)
                .then(() => true, () => false);
            if (!stillOnDetail) {
                await this.driver.back().catch(() => { });
                await this.pause(1000);
            }
            return false;
        }
    }

    // A SIP pad in particular renders an "Auto Pay" bank-account section fetched live from the
    // server before finishing layout, occasionally pushing the amount field's own render past a
    // short timeout - a longer wait here absorbs that instead of failing on a slow but genuine load.
    async getOrderPadAmount(timeout = 9000) {
        const el = await this.findElement(this.amountInput, timeout);
        return await el.getText();
    }

    // The minimum shown here is the order pad's own - it's frequently NOT the same figure as the
    // fund detail screen's "Minimum Investment Amount" (verified live: a fund whose lump-sum
    // minimum is ₹5000 opened a SIP pad defaulting to ₹1500 instead), so it has to be read fresh
    // off whichever pad is currently open rather than reused from the fund detail screen.
    async getOrderPadMinAmount() {
        const nodes = await this.getDescribedElements();
        const minNode = nodes.find(n => /^Min\.\s*₹/.test(n.desc.trim()));
        if (!minNode) return null;
        const m = minNode.desc.match(/₹([\d,]+)/);
        return m ? Number(m[1].replace(/,/g, '')) : null;
    }

    // "+ ₹<amount>" adds that amount to whatever's currently entered (verified live: ₹1000 -> click
    // -> ₹2000 -> click -> ₹3000) - not a fixed "set to" button.
    async clickAddAmountButton(timeout = 5000) {
        const el = await this.findElement('android=new UiSelector().descriptionContains("+ ₹")', timeout);
        const label = (await el.getAttribute('content-desc')) || '';
        await el.click();
        console.log(`Clicked "${label}" quick-add button`);
        await this.pause(800);
        return label;
    }

    async goBackFromOrderPad() {
        await this.driver.back();
        await this.pause(800);
        console.log('Navigated back from order pad');
    }

    // The amount field always opens pre-filled with a default (the minimum) - clearing it is the
    // only way to observe SUBMIT's disabled state, since it's enabled by default otherwise.
    async clearOrderPadAmount(timeout = 5000) {
        const el = await this.findElement(this.amountInput, timeout);
        await el.click();
        await el.clearValue();
        console.log('Cleared order pad amount');
    }

    async isSubmitButtonDisabled(timeout = 5000) {
        const el = await this.findElement(this.submitButton, timeout);
        return !(await el.isEnabled());
    }

    // One back-press returns from a fund detail screen straight to whatever list opened it (e.g.
    // Trending Funds) - verified live, no intermediate screen to get through first.
    async goBackFromFundDetail() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from fund detail');
    }

    // Shared by both One Time and Start SIP: confirms the amount field defaults to the minimum
    // stated on THIS pad (One Time and SIP can - and did, live - have different minimums for the
    // same fund), then confirms the "+₹<amount>" button actually increases it.
    async verifyOrderPadDefaults(label) {
        await this.pause(1000);
        const before = this.parseCurrency(await this.getOrderPadAmount());
        const expected = await this.getOrderPadMinAmount();
        const defaultMatches = !isNaN(before) && expected !== null && before === expected;
        console.log(`${label}: default amount = ${before} (expected minimum ${expected}, per "Min. ₹..." text) - ${defaultMatches ? 'PASS' : 'FAIL'}`);

        await this.clickAddAmountButton();
        const after = this.parseCurrency(await this.getOrderPadAmount());
        const increased = !isNaN(after) && !isNaN(before) && after > before;
        console.log(`${label}: amount after quick-add = ${after} - ${increased ? 'PASS (increased)' : 'FAIL'}`);

        return { before, after, defaultMatches, increased };
    }

    // Wraps the whole Start SIP flow so any way it can fail to pan out - the button not being
    // clickable at all, or the tap succeeding but landing on a screen without the expected amount
    // field (verified live: happens for pure ETF/Index NFOs, whose SIP button is tappable but
    // doesn't lead to a real order pad) - is treated the same way: skip it and let the caller carry
    // on with the rest of its flow, rather than letting either failure crash the whole run.
    async attemptStartSipFlow(label = 'Start SIP') {
        const opened = await this.clickStartSipButtonIfApplicable();
        if (!opened) return null;

        try {
            const result = await this.verifyOrderPadDefaults(label);
            await this.goBackFromOrderPad();
            return result;
        } catch (err) {
            console.log(`Start SIP did not open a usable order pad for this fund (${err.message}) - skipping`);
            // For funds where Start SIP isn't applicable, tapping it does nothing (the button still
            // reports enabled), so the app is still on the fund detail screen - pressing Back here
            // would navigate AWAY from it. Only back out if the detail screen is no longer showing.
            const navAsOn = 'android=new UiSelector().descriptionContains("NAV as on")';
            const onDetail = () => this.findElement(navAsOn, 2000).then(() => true, () => false);
            if (await onDetail()) {
                console.log('Still on fund detail screen - Start SIP not applicable for this fund, skipping');
                return null;
            }
            await this.driver.back().catch(() => { });
            await this.pause(1000);
            return null;
        }
    }

    async clickExploreTab(timeout = 5000) {
        await this.click(this.exploreTab, timeout);
        console.log('Clicked Explore tab');
    }

    // Same boundary-scroll + `seen` accumulation pattern as ResearchCalls.countSymbols - scrolls
    // until the visible set of category cards stops changing, collecting every distinct one along
    // the way (stableEntryId truncates each card down to just its category name), so the final
    // count reflects everything under Category Solutions rather than just what's on screen at rest.
    // Uses the single-getPageSource scroller rather than scrollToBoundary: the per-card
    // $$(selector) + getAttribute() round trips scrollToBoundary makes hung live on this screen
    // ("Timed out after 15000ms waiting for: captureVisibleSignature", TC 28), the same failure
    // BasePage.captureVisibleSignatureByDescRegex documents for Option Chain.
    async countCategorySolutionsHeaders(maxScrolls = 15) {
        await this.findElement(this.categorySolutionsLabel, 8000);
        const seen = new Set();
        await this.scrollToBoundaryByDescRegex(this.categorySolutionsCardRegex, 'down', { maxScrolls, seen });

        const headers = [...seen];
        console.log(`Category Solutions - ${headers.length} header(s) found:`);
        headers.forEach(h => console.log(`  - ${h}`));
        return headers;
    }

    async scrollExploreToTop(maxScrolls = 15) {
        await this.scrollToBoundaryByDescRegex(this.categorySolutionsCardRegex, 'up', { maxScrolls });
        console.log('Scrolled to top of Explore tab');
    }

    // One incremental scroll-down step on the Explore tab - used between categories so the next
    // one isn't left sitting right at the bottom edge of the screen (same borderline-visible
    // positioning that caused its tag list to fail to render for "Index Fund").
    async scrollExploreDown() {
        await this.swipe('down');
        await this.pause(500);
        console.log('Scrolled down on Explore tab');
    }

    // Reads "Available: <N> funds" straight off the (collapsed) category card - the ground truth
    // to compare against the fund list's own "<N> Results" once its "All" tag is selected.
    async getCategoryFundCount(categoryName) {
        const nodes = await this.getDescribedElements();
        const card = nodes.find(n => n.desc.startsWith(`${categoryName} category.`));
        if (!card) return null;
        const m = card.desc.match(/Available:\s*(\d+)\s*funds/i);
        return m ? Number(m[1]) : null;
    }

    // Cards further down the Category Solutions list (Index Fund, Funds of Funds, Solution
    // Oriented) aren't on-screen yet after collapsing a prior category - scrolls down until the
    // target card is visible. A no-op (no swipes) if it's already on-screen.
    async scrollToCategoryCard(categoryName, maxScrolls = 10) {
        const selector = `android=new UiSelector().descriptionContains("${categoryName} category")`;
        for (let i = 0; i < maxScrolls; i++) {
            if (await this.isElementVisible(selector, 1000)) {
                console.log(`Scrolled to "${categoryName}" category card`);
                return true;
            }
            await this.swipe('down');
            await this.pause(400);
        }
        const found = await this.isElementVisible(selector, 1000);
        if (!found) console.log(`"${categoryName}" category card not found after ${maxScrolls} scrolls`);
        return found;
    }

    // Tapping a category card toggles its tag list open/closed in place (verified live: its own
    // content-desc switches between "...Double tap to show the tags..." and "...hide the tags...").
    async clickCategoryCard(categoryName, timeout = 5000) {
        await this.click(`android=new UiSelector().descriptionContains("${categoryName} category")`, timeout);
        console.log(`Clicked "${categoryName}" category card`);
    }

    // For a category card near the bottom of the screen (Index Fund, Funds of Funds, Solution
    // Oriented), expanding it doesn't mount its tag list right away - like the section widgets
    // elsewhere on this screen, the tags only render once scrolled into view. Matched generically
    // (not by the "All" tag specifically) since not every category has one - "Index Fund" expands
    // to a single tag chip named "Index Fund" itself, with no "All" at all. A no-op if any tag is
    // already visible.
    async scrollToCategoryTags(maxScrolls = 10) {
        const selector = 'android=new UiSelector().descriptionContains("Double tap to view funds under this tag")';
        for (let i = 0; i < maxScrolls; i++) {
            if (await this.isElementVisible(selector, 1000)) {
                console.log('Scrolled to category tag list');
                return true;
            }
            await this.swipe('down');
            await this.pause(400);
        }
        const found = await this.isElementVisible(selector, 1000);
        if (!found) console.log(`Category tag list not found after ${maxScrolls} scrolls`);
        return found;
    }

    // Tags render in a fixed order once a category is expanded - "All" is always first.
    async getCategoryTags() {
        const nodes = await this.getDescribedElements();
        return nodes.filter(n => n.desc.includes('Double tap to view funds under this tag')).map(n => n.desc.split('.')[0].trim());
    }

    async clickCategoryTag(tagName, timeout = 5000) {
        await this.click(`android=new UiSelector().description("${tagName}., Double tap to view funds under this tag.")`, timeout);
        console.log(`Clicked "${tagName}" tag`);
    }

    // "<N> Results" on the filtered fund list screen reached by selecting a category tag.
    async getFilteredResultsCount() {
        const nodes = await this.getDescribedElements();
        const node = nodes.find(n => /^\d+\s+Results$/i.test(n.desc.trim()));
        return node ? Number(node.desc.match(/\d+/)[0]) : null;
    }

    // The local search bar on a filtered fund list screen (e.g. Equity/All) is a custom-drawn
    // Compose control that ignores Appium's click()/setValue()/mobile: doubleClickGesture entirely -
    // only a genuine adb-level double-tap (see BasePage.adbDoubleTap) opens its keyboard, after
    // which adb's own text-injection reaches it like real typing does (verified live: results count
    // dropped from 1012 to 42, all matching "SBI").
    async searchLocalFundList(query, timeout = 5000) {
        const nodes = await this.getDescribedElements();
        const node = nodes.find(n => n.desc.startsWith('Search bar.'));
        if (!node) throw new Error('Local search bar not found on this screen');
        const x = Math.round((node.x1 + node.x2) / 2);
        const y = Math.round((node.y1 + node.y2) / 2);
        this.adbDoubleTap(x, y);
        await this.pause(800);
        this.adbTypeText(query);
        await this.pause(1200);
        console.log(`Typed "${query}" into local search bar`);
    }

    // Erases the typed query by backspacing character-by-character (per instruction: not by
    // locating/tapping a clear/X control) - verified live: 3 backspaces after "SBI" restored the
    // full unfiltered "1012 Results" list.
    async clearLocalSearch(charCount) {
        this.adbBackspace(charCount);
        await this.pause(1000);
        console.log(`Cleared local search bar by backspacing ${charCount} character(s)`);
    }

    // The "+" icon that reopens the tag list on top of the currently filtered fund list, letting a
    // different tag be selected without leaving the screen (verified live: selecting a new tag
    // there replaces the active filter and updates the results count in place).
    async clickAddFilterButton(timeout = 5000) {
        await this.click(this.addFilterButton, timeout);
        console.log('Clicked "Add filter" (+) button');
    }

    async goBackFromFundList() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from fund list');
    }

    // One back-press from the Reports page returns straight to the Accounts tab (verified live) -
    // navigateBackToHome doesn't apply here since it looks for the Home tab's own Handpick
    // Collections section, which Accounts never shows.
    async goBackFromReports() {
        await this.driver.back();
        await this.pause(1000);
        console.log('Navigated back from Reports to Accounts tab');
    }
}

module.exports = { MutualFundsPage, parsePortfolioSummary, getExpectedFinancialYearLabel, daysBetween };
