// The page an unpaired device sees (VW-854).
//
// A Home Screen app keeps its own cookies, so pairing in Safari would not pair the app. In
// a browser the page therefore explains how to add the app and shows no code field; in the
// app it asks for the code shown on the Mac. Which of the two it is running in is a guess,
// so the browser view always has a button that opens the code field.
//
// It stands alone on purpose. It carries no write token, no data and none of the app
// bundle, so its colours are copies of the theme's and its font is the device's own.

import { PAIR_PATH } from './gate.js';

export interface PairPage {
  html: string;
  contentSecurityPolicy: string;
}

export function renderPairPage(nonce: string): PairPage {
  return {
    html: `${HEAD}${BODY}<script nonce="${nonce}">${PAIR_SCRIPT}</script></body></html>`,
    contentSecurityPolicy: [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      `script-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self'",
      "manifest-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  };
}

const HEAD = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Pair with Voltras</title>
<link rel="manifest" href="/app/manifest.webmanifest">
<link rel="apple-touch-icon" href="/app/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-title" content="Voltras">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#252321">
<style>
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: #252321; color: #f9f6f3; font: 500 17px/1.4 system-ui, sans-serif; }
main { max-width: 620px; margin: 0 auto; padding: calc(28px + env(safe-area-inset-top)) 24px 24px; }
h1 { margin: 0 0 8px; font-size: 32px; line-height: 1.3; }
h2 { margin: 0 0 6px; font-size: 18px; }
p { margin: 0; }
.dim, li p { color: #a29f9d; }
ol { margin: 24px 0; padding: 0; list-style: none; counter-reset: step; }
li { position: relative; margin-bottom: 24px; padding-left: 34px; font-size: 20px; counter-increment: step; }
li::before { position: absolute; left: 0; color: #a29f9d; font-size: 22px; font-weight: 700; line-height: 1.3; content: counter(step); }
li p { margin-top: 4px; font-size: 16px; }
input, button { width: 100%; min-height: 64px; border-radius: 12px; font: inherit; }
input { margin: 24px 0; padding: 0 16px; border: 1px solid #a29f9d; background: transparent; color: inherit; font-size: 28px; letter-spacing: 3px; text-transform: uppercase; }
input::placeholder { color: #888684; }
button { border: 0; background: #ff7900; color: #1c1916; font-size: 22px; font-weight: 700; }
button:disabled { opacity: 0.6; }
button.link { min-height: 48px; padding: 0; background: none; color: #a29f9d; font-size: 16px; font-weight: 500; text-align: left; text-decoration: underline; }
#status { min-height: 24px; margin: 16px 0; }
.card { margin: 24px 0; padding: 18px; border-radius: 16px; background: #31302f; }
.card p { margin-top: 6px; color: #a29f9d; }
@media (min-width: 600px) and (min-height: 600px) {
  main { padding-top: 20vh; }
  h1 { font-size: 40px; }
  body { font-size: 20px; }
  input, button { min-height: 80px; }
  input { font-size: 36px; }
  button { font-size: 28px; }
}
</style>
</head>
`;

const BODY = `<body>
<main id="install">
<h1>Add this to your Home Screen</h1>
<p class="dim">Pairing happens in the app you add, not here in Safari.</p>
<ol>
<li>Tap Share<p>If you do not see it, tap the ••• button first</p></li>
<li>Tap Add to Home Screen<p>Leave Open as Web App turned on, then tap Add</p></li>
<li>Open Voltras from the Home Screen<p>It asks for the code on the Mac. Keep that page open while you set up this <span class="device">phone</span>.</p></li>
</ol>
<button class="link" id="installed" type="button">Already opened it from the Home Screen? Enter the code</button>
</main>
<main id="enter" hidden>
<h1>Pair this <span class="device">phone</span></h1>
<p class="dim">Type the code shown beside the QR code on the Mac.</p>
<form id="pair">
<input id="code" aria-label="Pairing code" placeholder="ABCD 2345" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" required>
<button id="send">Pair</button>
</form>
<p id="status" role="status"></p>
<p class="dim">No code on the Mac? Open the dashboard there and choose Phones in the menu.</p>
</main>
<main id="paired" hidden>
<h1>This <span class="device">phone</span> is paired</h1>
<p class="dim">You can revoke it on the Mac at any time.</p>
<div class="card">
<h2>It can</h2>
<p>Show the workout</p>
<p>Add rest time or skip a rest</p>
<p>Save effort after a set</p>
<p>Save bodyweight and check-ins</p>
</div>
<div class="card">
<h2>It cannot</h2>
<p>Load, release or stop a unit</p>
<p>To stop, use the unit's controls</p>
</div>
<button id="open" type="button">Open the workout</button>
</main>
`;

/** Exported for the tests, which run it against {@link renderPairPage}'s own markup. */
export const PAIR_SCRIPT = `
const at = (id) => document.getElementById(id);
const show = (id) => {
  for (const view of ['install', 'enter', 'paired']) at(view).hidden = view !== id;
};
const matches = (query) => window.matchMedia(query).matches;
if (matches('(min-width: 600px) and (min-height: 600px)')) {
  for (const word of document.querySelectorAll('.device')) word.textContent = 'iPad';
}
const isApp = navigator.standalone === true ||
  ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => matches('(display-mode: ' + mode + ')'));
show(isApp ? 'enter' : 'install');
at('installed').addEventListener('click', () => {
  show('enter');
  at('code').focus();
});
at('open').addEventListener('click', () => location.replace('/app'));
at('pair').addEventListener('submit', async (event) => {
  event.preventDefault();
  at('send').disabled = true;
  at('status').textContent = 'Pairing';
  try {
    const reply = await fetch('${PAIR_PATH}', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: at('code').value }),
    });
    if (reply.ok) {
      show('paired');
      return;
    }
    at('status').textContent = reply.status === 403
      ? 'That code did not work. Check it against the Mac, which may be showing a new one.'
      : 'The Mac could not save the pairing. Make a new code there and try again.';
  } catch {
    at('status').textContent = 'The Mac did not answer. Try again.';
  }
  at('send').disabled = false;
});
`;
