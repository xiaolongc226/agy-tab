/**
 * Chrome Native Messaging framing (4-byte little-endian uint32 length prefix + UTF-8 JSON).
 */

export class NativeMessagingReader {
  constructor(stream, onMessage, onError) {
    this.stream = stream;
    this.onMessage = onMessage;
    this.onError = onError || (() => {});
    this.buffer = Buffer.alloc(0);
    this._onData = (chunk) => this._handleData(chunk);
    this.stream.on('data', this._onData);
  }

  _handleData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const msgLen = this.buffer.readUInt32LE(0);
      if (msgLen === 0 || msgLen > 64 * 1024 * 1024) {
        this.onError(new Error(`Invalid native message length: ${msgLen}`));
        this.buffer = Buffer.alloc(0);
        return;
      }
      if (this.buffer.length < 4 + msgLen) {
        return;
      }
      const payloadBuf = this.buffer.subarray(4, 4 + msgLen);
      this.buffer = this.buffer.subarray(4 + msgLen);
      try {
        const parsed = JSON.parse(payloadBuf.toString('utf8'));
        this.onMessage(parsed);
      } catch (err) {
        this.onError(new Error(`Failed to parse native message JSON: ${err.message}`));
      }
    }
  }

  destroy() {
    this.stream.off('data', this._onData);
  }
}

export function writeNativeMessage(stream, message) {
  const json = Buffer.from(JSON.stringify(message), 'utf8');
  // Chrome Native Messaging limit is 1 MB from host to extension
  if (json.length > 1024 * 1024) {
    throw new Error(`Native message exceeds 1MB limit (${json.length} bytes)`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  stream.write(Buffer.concat([header, json]));
}
