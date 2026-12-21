const BasePage = require('../Login/BasePage');

// Read-only Basket screen validation. "New Basket" is a confirmed app-side Compose bug
// (unresponsive to all synthetic taps, oversized/wrong accessibility bounds) — not
// automated here, see memory/CLAUDE notes. EXECUTE is deliberately never tapped: it
// would place every item in the basket as a real order.
const SEL = {
  basketTab:     '//*[starts-with(@content-desc,"Basket") and contains(@content-desc,"Tab")]',
  newBasketBtn:  '//*[starts-with(@content-desc,"New Basket")]',
  basketListRow: '//*[contains(@content-desc,"Created on") and contains(@content-desc,"items")]',
  itemCountText: '//*[contains(@content-desc,"items") and contains(@content-desc,"loaded")]',
  basketItem:    '//*[contains(@content-desc,"Double tap to View option")]',
  executeBtn:    '//*[@content-desc="EXECUTE" or @text="EXECUTE"]',
  addSymbolsBtn: '//*[@content-desc="Add symbols to your basket"]',
  searchBar:     '//*[contains(@content-desc,"Search")]',
  searchField:   'android=new UiSelector().className("android.widget.Button").instance(0)',
  addBuyBtn:     '//*[@content-desc="ADD BUY"]',
  padBuyBtn:     '//*[@content-desc="ADD BUY" or @content-desc="BUY"]',
  // Confirmed live that the basket detail screen's own dismiss control reads "Close,
  // Double tap to close" - not "Back"/"go back" like most other screens in this app.
  closeBtn:      '//*[@content-desc="Back" or contains(@content-desc,"go back") or @content-desc="Close" or contains(@content-desc,"Double tap to close")]',
};

class BasketPage extends BasePage {

  async tapBasketTab() { return this.findAndTap(SEL.basketTab, 5000); }

  async isNewBasketVisible() { return this.isDisplayed(SEL.newBasketBtn, 3000); }

  // Returns each saved basket's raw row text (name, created date, item count).
  async getBasketListRows() {
    try {
      const src = await driver.getPageSource();
      const rows = [...src.matchAll(/content-desc="([^"]*Created on[^"]*items[^"]*)"/g)].map(m => m[1]);
      return rows;
    } catch { return []; }
  }

  async openBasket(index = 0) {
    const rows = await $$(SEL.basketListRow);
    if (rows.length <= index) return false;
    await rows[index].click();
    return true;
  }

  async isBasketDetailLoaded(timeout = 5000) { return this.isDisplayed(SEL.executeBtn, timeout); }

  // Parses the "N/M items loaded" style counter into { loaded, total }.
  async getItemCount() {
    try {
      const src = await driver.getPageSource();
      const m = src.match(/(\d+)\s*\/\s*(\d+)/);
      if (!m) return null;
      return { loaded: m[1], total: m[2] };
    } catch { return null; }
  }

  async swipeUp() {
    const { width, height } = await driver.getWindowRect();
    await browser.action('pointer', { parameters: { pointerType: 'touch' } })
      .move({ x: Math.round(width * 0.5), y: Math.round(height * 0.8) }).down()
      .move({ x: Math.round(width * 0.5), y: Math.round(height * 0.3), duration: 400 }).up().perform();
    await browser.pause(400);
  }

  async swipeDown() {
    const { width, height } = await driver.getWindowRect();
    await browser.action('pointer', { parameters: { pointerType: 'touch' } })
      .move({ x: Math.round(width * 0.5), y: Math.round(height * 0.3) }).down()
      .move({ x: Math.round(width * 0.5), y: Math.round(height * 0.8), duration: 400 }).up().perform();
    await browser.pause(400);
  }

  // Parses each item row: "Side: X ,Name: Y, Quantity: N, Order price: P, Exchange: E,
  // Product type: T, Order type: O, Double tap to View option".
  async getBasketItems() {
    try {
      const src  = await driver.getPageSource();
      const rows = [...src.matchAll(/content-desc="(Side:[^"]*Double tap to View option)"/g)].map(m => m[1]);
      return rows.map(raw => {
        const side       = raw.match(/Side:\s*([a-zA-Z]+)/);
        const name       = raw.match(/Name:\s*([^,]+)/);
        const qty        = raw.match(/Quantity:\s*(\d+)/);
        const price      = raw.match(/Order price:\s*([\d,.]+)/);
        const exchange   = raw.match(/Exchange:\s*([A-Z]+)/);
        const productType = raw.match(/Product type:\s*([a-zA-Z]+)/);
        const orderType  = raw.match(/Order type:\s*([a-zA-Z]+)/);
        return {
          raw,
          side: side ? side[1] : null,
          name: name ? name[1].trim() : null,
          qty: qty ? qty[1] : null,
          price: price ? price[1] : null,
          exchange: exchange ? exchange[1] : null,
          productType: productType ? productType[1] : null,
          orderType: orderType ? orderType[1] : null,
        };
      });
    } catch { return []; }
  }

  async isExecuteVisible(timeout = 3000) { return this.isDisplayed(SEL.executeBtn, timeout); }

  // EXECUTE's enabled/clickable flags. A greyed-out (disabled) button reports enabled="false"
  // and/or clickable="false"; either one means it is not actionable.
  async getExecuteState() {
    try {
      const el = await $(SEL.executeBtn);
      await el.waitForDisplayed({ timeout: 3000 });
      const enabled   = await el.getAttribute('enabled');
      const clickable = await el.getAttribute('clickable');
      return { enabled: enabled === 'true', clickable: clickable === 'true' };
    } catch { return null; }
  }

  // Opens global search from the (empty) basket detail screen: either the "Add symbols to
  // your basket" button or a search bar.
  async openSearch() {
    return (await this.findAndTap(SEL.addSymbolsBtn, 3000)) || (await this.findAndTap(SEL.searchBar, 3000));
  }

  // The search field is a plain Button, already focused when the search screen opens - typed
  // into with real key events (same quirk as the Watchlist search).
  async typeSearch(query) {
    const field = await $(SEL.searchField);
    await field.waitForDisplayed({ timeout: 5000 });
    await field.click();
    await browser.pause(300);
    for (const ch of query) {
      await driver.keys(ch);
      await browser.pause(60);
    }
  }

  // Taps the first search result whose description starts with `symbol`. Returns its text or null.
  async tapFirstSearchResult(symbol, timeout = 6000) {
    const sel = `//*[starts-with(@content-desc,"${symbol}") and contains(@content-desc,"Double tap to open Quote Screen")]`;
    try {
      const el = await $(sel);
      await el.waitForDisplayed({ timeout });
      const desc = await el.getAttribute('content-desc');
      await el.click();
      return desc;
    } catch { return null; }
  }

  async tapAddBuy(timeout = 5000) { return this.findAndTap(SEL.addBuyBtn, timeout); }

  // Taps the order pad's own ADD BUY (drawn on top of the Quote's button, so the last match).
  async confirmAddBuyOnPad(timeout = 5000) {
    try {
      await browser.pause(800);
      await browser.waitUntil(async () => (await $$(SEL.padBuyBtn)).length > 0, { timeout, interval: 300 });
      const btns = await $$(SEL.padBuyBtn);
      await btns[btns.length - 1].click();
      return true;
    } catch { return false; }
  }

  // Polls the page source for the "Added to basket: <name>" toast (it vanishes quickly).
  // Returns the toast text, or null.
  async waitForAddedToast(timeout = 4000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        const src = await driver.getPageSource();
        const m = src.match(/Added to basket:\s*([^"<&\n]*)/i);
        if (m) return m[0].trim();
      } catch {}
      await browser.pause(150);
    }
    return null;
  }

  async closeBasketDetail() { return this.findAndTap(SEL.closeBtn, 3000); }

  // "Basket Orders" row in the hamburger drawer (content-desc "Basket Orders\nPlace Multiple
  // Orders in one go") - lands on the same Basket tab as Orders -> Basket.
  async openBasketOrdersFromMenu() {
    if (!(await this.findAndTap('//*[contains(@content-desc,"Hamburger") or contains(@content-desc,"hamburger")]', 5000))) return false;
    await browser.pause(800);
    return this.scrollDrawerAndTap('//*[starts-with(@content-desc,"Basket Orders")]');
  }
}

module.exports = new BasketPage();
