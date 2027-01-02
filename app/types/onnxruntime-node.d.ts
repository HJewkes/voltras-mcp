// For src/voice/vad.ts, which the app never runs. The root checks it against the real types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

export class Tensor {
  constructor(type: string, data: ArrayLike<unknown>, dims: readonly number[]);
  data: Loose;
}

export class InferenceSession {
  static create(path: string): Promise<InferenceSession>;
  run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>;
}
