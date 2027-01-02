/** What a suite needs to run in the browser, where there is no Jest. */
export interface Kit {
  describe: (name: string, body: () => void) => void;
  it: (name: string, body: () => void | Promise<void>) => void;
  expect: jest.Expect;
}
