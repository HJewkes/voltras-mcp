import { whenFree } from '../../src/engine/when-free';

const busy = Object.assign(new Error('busy'), { code: 'STORE_TRANSACTION_BUSY' });

test('a page read while sync is saving is read again once that is done', async () => {
  const read = jest.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
  read.mockResolvedValue('the page');

  await expect(whenFree(read)).resolves.toBe('the page');
  expect(read).toHaveBeenCalledTimes(3);
});

test('any other error is told at once', async () => {
  const read = jest.fn().mockRejectedValue(new Error('broken'));

  await expect(whenFree(read)).rejects.toThrow('broken');
  expect(read).toHaveBeenCalledTimes(1);
});

test('a store that never gets free is an error in the end', async () => {
  await expect(whenFree(() => Promise.reject(busy), 3)).rejects.toBe(busy);
});
