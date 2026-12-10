import { vi } from 'vitest';

/** Minimal EventSource stand-in: tests push server events with emit(). */
export class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readonly url: string;
  /** Set to FakeEventSource.CLOSED before emitting 'error' to simulate a stream the browser gave up on. */
  readyState = FakeEventSource.CONNECTING;
  closed = false;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeEventSource.instances.push(this);
  }

  emit(type: string, data?: unknown) {
    this.dispatchEvent(data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) }));
  }

  /** The connection succeeded. */
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.emit('open');
  }

  /** The browser gave up on the stream for good (non-200 or wrong content type). */
  fail() {
    this.readyState = FakeEventSource.CLOSED;
    this.emit('error');
  }

  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  static install() {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  }

  static last(): FakeEventSource {
    const source = FakeEventSource.instances.at(-1);
    if (!source) throw new Error('no EventSource was opened');
    return source;
  }

  /** Streams opened and not closed yet: a component should hold at most one. */
  static openCount(): number {
    return FakeEventSource.instances.filter((source) => !source.closed).length;
  }
}
