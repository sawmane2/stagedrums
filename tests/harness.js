// Shared setup for the browser tests: which browser to drive.
// Order: $CHROME_PATH, then the Google Chrome installed on this computer (no download needed),
// then Playwright's own Chromium (`npx playwright install chromium`).
const fs = require('fs');
const { chromium } = require('playwright');
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
function browser() {
  if (process.env.CHROME_PATH) return { executablePath: process.env.CHROME_PATH };
  if (process.platform === 'darwin' && fs.existsSync(MAC_CHROME)) return { executablePath: MAC_CHROME };
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) return { executablePath: p };
  return {};   // Playwright's bundled Chromium
}
module.exports = { chromium, SD_BROWSER: browser() };
