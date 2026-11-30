#!/usr/bin/env node
/**
 * Runs the cookie-box script of shared/src/browser-consent.ts against local pages in a real
 * Chromium, the way both browsers (the server's Playwright one and the desktop app's) run it.
 *
 * A box is refused, whether it is plain, behind an open shadow root or drawn late; a box with only
 * an accept control stays; a box found while a password field is being filled waits for the field;
 * a page's own "Reject all" button that is not part of a box is left to the bot. Exits non-zero
 * when a page comes out differently.
 */
/* global document -- the functions given to page.evaluate run in the page */
import { createServer } from 'node:http';
import { chromium, chromiumExecutable } from './playwright.mjs';
import { CONSENT_SCRIPT } from '../shared/src/browser-consent.ts';

const box = (inner) =>
  '<div id="notice" style="position:fixed;bottom:0;left:0;right:0;padding:16px;background:#eee">' +
  '<p>We use cookies to improve this site.</p>' +
  inner +
  '</div>';
const decide =
  '<script>function decide(v){document.querySelector("output").textContent=v;var n=document.getElementById("notice");if(n)n.remove()}</script>';
const reject = '<button onclick="decide(\'rejected\')">Reject all</button>';
const accept = '<button onclick="decide(\'accepted\')">Accept all</button>';
const main = '<main><output>banner</output></main>';

const pages = {
  plain: main + box(accept + reject) + decide,
  shadow: `${main}<div id="notice" style="position:fixed;bottom:0;left:0;right:0;padding:16px">
    <x-text></x-text><x-actions></x-actions></div><script>
    function decide(v){document.querySelector("output").textContent=v;var n=document.getElementById("notice");if(n)n.remove()}
    customElements.define("x-text", class extends HTMLElement {
      connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<p>We use cookies here.</p>"; }
    });
    customElements.define("x-actions", class extends HTMLElement {
      connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        const accept = document.createElement("button");
        accept.textContent = "Accept all";
        accept.onclick = () => decide("accepted");
        const reject = document.createElement("button");
        reject.textContent = "Reject all";
        reject.onclick = () => decide("rejected");
        root.append(accept, reject);
      }
    });
  </script>`,
  acceptOnly: main + box(accept) + decide,
  focused:
    '<main><input id="pw" type="password" autofocus><output>banner</output></main>' +
    box(accept + reject) +
    decide,
  pageButton:
    '<main><output>untouched</output><button onclick="this.previousElementSibling.textContent=\'clicked\'">Reject all</button></main>',
  late:
    main +
    '<script>function decide(v){document.querySelector("output").textContent=v;var n=document.getElementById("notice");if(n)n.remove()}' +
    'setTimeout(function(){document.body.insertAdjacentHTML("beforeend", ' +
    JSON.stringify(box(accept + reject)) +
    ')}, 400);</script>',
};

const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end('<!doctype html>' + (pages[request.url.slice(1)] ?? '<main>nothing</main>'));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

const browser = await chromium.launch({ executablePath: chromiumExecutable() });
const page = await browser.newPage();
const output = () => page.evaluate(() => document.querySelector('output')?.textContent ?? null);
const result = async (name, expected) => {
  await page.goto(origin + '/' + name);
  await page.evaluate(CONSENT_SCRIPT);
  await page.waitForTimeout(1_500);
  const got = await output();
  return { name, expected, got, ok: got === expected };
};

const results = [];
results.push(await result('plain', 'rejected'));
results.push(await result('shadow', 'rejected'));
results.push(await result('acceptOnly', 'banner'));
results.push(await result('late', 'rejected'));
// A field is being filled: the box waits, then is refused once the field is left.
await page.goto(origin + '/focused');
await page.evaluate(CONSENT_SCRIPT);
await page.waitForTimeout(700);
const whileTyping = await output();
await page.evaluate(() => document.getElementById('pw').blur());
await page.waitForTimeout(900);
const afterTyping = await output();
results.push({
  name: 'focused',
  expected: 'banner then rejected',
  got: whileTyping + ' then ' + afterTyping,
  ok: whileTyping === 'banner' && afterTyping === 'rejected',
});
results.push(await result('pageButton', 'untouched'));

await browser.close();
server.close();
for (const one of results) console.log((one.ok ? 'ok   ' : 'FAIL ') + one.name + ': ' + one.got);
const failed = results.filter((one) => !one.ok).length;
console.log(failed ? failed + ' page(s) came out differently' : 'all pages came out as expected');
process.exit(failed ? 1 : 0);
