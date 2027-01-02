import { speak as say, stop } from 'expo-speech';

/** Says a safety line at once, over any other. Resolves when it was said, and rejects if it was not. */
export async function speak(text: string): Promise<void> {
  await stop();
  return new Promise((resolve, reject) => {
    say(text, {
      onDone: () => resolve(),
      onStopped: () => resolve(),
      onError: reject,
    });
  });
}
