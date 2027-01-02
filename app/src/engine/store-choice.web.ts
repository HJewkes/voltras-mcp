/** `?store=made-up` shows a made-up year in a browser, and runs no engine. */
export const isMadeUp = (): boolean =>
  new URLSearchParams(window.location.search).get('store') === 'made-up';
