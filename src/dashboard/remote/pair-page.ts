// The page an unpaired device sees (VW-854): one field for the code shown on the Mac.
//
// It stands alone on purpose. It carries no write token, no data and none of the app
// bundle. It has the app's Home Screen tags, because the owner installs from here first:
// a Home Screen app keeps its own cookies, so pairing in the browser would not pair it.

import { PAIR_PATH } from './gate.js';

export interface PairPage {
  html: string;
  contentSecurityPolicy: string;
}

export function renderPairPage(nonce: string): PairPage {
  return {
    html: `${HEAD}${BODY}<script nonce="${nonce}">${SCRIPT}</script></body></html>`,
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
<style>
body { margin: 0; padding: 32px 24px; background: #101010; color: #f3f4f6; font: 18px/1.5 system-ui, sans-serif; }
main { max-width: 420px; margin: 0 auto; }
input, button { box-sizing: border-box; width: 100%; padding: 14px; border-radius: 10px; font: inherit; }
input { border: 1px solid #6b7280; background: #1f1f1f; color: inherit; font-size: 28px; letter-spacing: 4px; text-align: center; text-transform: uppercase; }
button { margin-top: 16px; border: 0; background: #f3f4f6; color: #101010; font-weight: 600; }
</style>
</head>
`;

const BODY = `<body>
<main>
<h1>Pair this device</h1>
<p>Add this page to your Home Screen and open it from there first. Then type the code shown on your Mac.</p>
<form id="pair">
<label for="code">Pairing code</label>
<input id="code" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" required>
<button id="send">Pair</button>
</form>
<p id="status" role="status"></p>
</main>
`;

const SCRIPT = `
const form = document.getElementById('pair');
const code = document.getElementById('code');
const send = document.getElementById('send');
const status = document.getElementById('status');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  send.disabled = true;
  status.textContent = 'Pairing';
  try {
    const reply = await fetch('${PAIR_PATH}', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: code.value }),
    });
    if (reply.ok) {
      location.replace('/app');
      return;
    }
    status.textContent = reply.status === 403
      ? 'That code did not work. Check it, or make a new one on your Mac.'
      : 'Your Mac could not save the pairing. Make a new code and try again.';
  } catch {
    status.textContent = 'Your Mac did not answer. Try again.';
  }
  send.disabled = false;
});
`;
