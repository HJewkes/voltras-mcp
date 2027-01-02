import { type FileHandle } from 'node:fs/promises';
import { type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';

/** An answer that is a file rather than JSON. */
export class FileReply {
  constructor(
    private readonly file: FileHandle,
    private readonly bytes: number,
    private readonly headers: OutgoingHttpHeaders,
  ) {}

  /** Sends the file and closes it. Gives the bytes sent, fewer when the device went away. */
  async send(res: ServerResponse, common: OutgoingHttpHeaders): Promise<number> {
    res.writeHead(200, { ...common, ...this.headers, 'content-length': this.bytes });
    const stream = this.file.createReadStream();
    await pipeline(stream, res).catch(() => undefined);
    return stream.bytesRead;
  }
}
