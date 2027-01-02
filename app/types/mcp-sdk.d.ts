// Shared code names these types, and the app never runs the package. Loose on purpose: the root
// checks the same code against the real ones.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type Call = (...args: Loose[]) => Loose;

export interface RegisteredTool {
  handler: Call;
  update(changes: object): void;
  remove(): void;
}

export type ReadResourceTemplateCallback = (uri: URL, variables: Record<string, Loose>) => Loose;

export class ResourceTemplate {
  constructor(uri: string, callbacks: object);
}

export class McpServer {
  constructor(...args: Loose[]);
  tool(name: string, ...rest: Loose[]): RegisteredTool;
  registerResource(
    name: string,
    uri: string | ResourceTemplate,
    config: object,
    read: Call,
  ): unknown;
  close(): Promise<void>;
  server: {
    notification(message: object): Promise<void>;
    sendResourceUpdated(message: { uri: string }): Promise<void>;
  };
}

export interface ListResourcesResult {
  [key: string]: unknown;
  resources: { uri: string; name: string; [key: string]: unknown }[];
}
