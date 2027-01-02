import { MADE_UP_QUESTIONS, type MadeUpQuestion } from '../../src/ui/plan-choice/made-up/source';

/** `?question=two` shows that one in a browser. */
export function madeUpQuestion(): MadeUpQuestion {
  const asked = new URLSearchParams(window.location.search).get('question');
  return MADE_UP_QUESTIONS.find((one) => one === asked) ?? 'none';
}
