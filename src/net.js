// Cliente WebSocket con reconexión automática y envelope de mensajes simple.
export class Net {
  constructor({ role, onMessage, onStatus }) {
    this.role = role;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.handlers = new Map();
    this.you = null;
    this.ws = null;
    this.retry = 0;
    this.closed = false;
    this.queue = [];

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.url = `${protocol}//${location.host}/ws`;
  }

  connect() {
    if (this.closed) return;
    this.onStatus?.('connecting');
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.retry = 0;
      this.onStatus?.('online');
      this.send('hello', { role: this.role });
      while (this.queue.length) this.sendRaw(...this.queue.shift());
    });

    ws.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === 'init') this.you = message.you;
      const list = this.handlers.get(message.type);
      if (list) for (const handler of list) handler(message);
      this.onMessage?.(message);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.onStatus?.('offline');
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      this.onStatus?.('offline');
    });
  }

  scheduleReconnect() {
    if (this.closed) return;
    this.retry += 1;
    const delay = Math.min(500 * 2 ** Math.min(this.retry, 5), 8000);
    setTimeout(() => this.connect(), delay);
  }

  on(type, handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(handler);
    return this;
  }

  sendRaw(type, payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.queue.push([type, payload]);
      return false;
    }
    this.ws.send(JSON.stringify({ type, ...payload }));
    return true;
  }

  send(type, payload = {}) {
    return this.sendRaw(type, payload);
  }

  // WebSocket no tiene backpressure: si el PC va lento, descartamos movimientos
  // viejos en vez de acumularlos. Los trazos nunca se descartan.
  get saturated() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount > 96 * 1024;
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}
